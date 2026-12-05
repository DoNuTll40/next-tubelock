import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerHlsVideoBitrate } from '../src/lib/hlsVideoBitrate.mjs';

const events = {
  BUFFER_RESET: 'buffer-reset',
  BUFFER_APPENDING: 'buffer-appending',
  FRAG_LOADING: 'frag-loading',
  FRAG_BUFFERED: 'frag-buffered',
  FRAG_CHANGED: 'frag-changed',
};

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0);

function makeHls() {
  const hls = new EventEmitter();
  return {
    readBitrate: registerHlsVideoBitrate(hls, events),
    emit(event, data) { hls.emit(events[event], events[event], data); },
  };
}

function probeSegment(cwd, index) {
  const { packets, streams } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'packet=size,duration:stream=time_base', '-of', 'json',
    `concat:init.mp4|segment-${index}.m4s`,
  ], { cwd, encoding: 'utf8' }));
  const [numerator, denominator] = streams[0].time_base.split('/').map(Number);
  const seconds = packets.reduce((sum, packet) => sum + Number(packet.duration), 0) * numerator / denominator;
  const bytes = packets.reduce((sum, packet) => sum + Number(packet.size), 0);
  return { bytes, kbps: Math.round(bytes * 8 / (seconds * 1000)) };
}

test('reports video-only bitrate from real HLS samples at the playback position', { skip: !hasFfmpeg }, (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'tubelock-video-bitrate-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'color=black:s=160x96:r=24:d=2',
    '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000:duration=4',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-g', '48', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls', '-hls_time', '2', '-hls_segment_type', 'fmp4',
    '-hls_segment_filename', 'segment-%d.m4s', 'stream.m3u8',
  ], { cwd });

  const init = readFileSync(join(cwd, 'init.mp4'));
  const segments = [0, 1].map((index) => readFileSync(join(cwd, `segment-${index}.m4s`)));
  const measured = segments.map((_, index) => probeSegment(cwd, index));
  const [first, second] = measured.map(({ kbps }) => kbps);
  assert.ok(second > first);
  assert.ok(segments[0].length > 2 * measured[0].bytes, 'audio and container materially change the first segment size');

  const f0 = { type: 'main', start: 0, end: 2 };
  const f1 = { type: 'main', start: 2, end: 4 };
  const { emit, readBitrate } = makeHls();
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, data: init });
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, data: segments[0] });
  emit('FRAG_CHANGED', { frag: f0 });
  assert.equal(readBitrate(1), null);
  emit('FRAG_BUFFERED', { frag: f0 });
  assert.equal(readBitrate(1), first);

  emit('BUFFER_APPENDING', { type: 'audio', frag: f0, data: segments[1] });
  emit('FRAG_BUFFERED', { frag: f0 });
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f1, data: segments[1] });
  emit('FRAG_BUFFERED', { frag: f1 });
  assert.equal(readBitrate(1.9), first);
  assert.equal(readBitrate(2), null);
  emit('FRAG_CHANGED', { frag: f1 });
  assert.equal(readBitrate(2), second);
  assert.equal(readBitrate(4), null);
  emit('FRAG_CHANGED', { frag: f0 });
  assert.equal(readBitrate(0.5), first);
  emit('BUFFER_RESET');
  assert.equal(readBitrate(0.5), null);

  const part = { index: 0, start: 0, end: 1 };
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, data: init });
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, part, data: segments[0] });
  emit('FRAG_LOADING', { frag: f0, part });
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, part, data: segments[1].subarray(0, -1) });
  emit('FRAG_BUFFERED', { frag: f0, part });
  assert.equal(readBitrate(0.5), null);
  emit('BUFFER_APPENDING', { type: 'audiovideo', frag: f0, part, data: segments[0] });
  emit('FRAG_BUFFERED', { frag: f0, part });
  assert.equal(readBitrate(0.5), first);
  assert.equal(readBitrate(1.5), null);
});
