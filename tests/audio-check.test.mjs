import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertAudioSamples } from '../scripts/audio-check.mjs';

const skip = spawnSync('ffmpeg', ['-version']).status !== 0;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = args => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], {
    cwd: dir, timeout: 15000, windowsHide: true,
  });
  return { run, file: name => path.join(dir, name) };
}

test('audio check accepts actual silent PCM samples in MP4', { skip }, async t => {
  const { run, file } = fixture(t);
  run(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '1', '-c:a', 'pcm_s16le', 'source.mp4']);
  await assertAudioSamples(file('source.mp4'), 'Source');
});

test('audio check rejects a FLAC header with no frames, even if FFmpeg exits successfully', { skip }, async t => {
  const { run, file } = fixture(t);
  for (const seconds of [0, 1]) {
    run(['-f', 'lavfi', '-i', 'sine=r=48000', '-t', String(seconds), '-c:a', 'flac', seconds + '.flac']);
  }
  assert.ok(fs.statSync(file('0.flac')).size > 0);
  await assert.rejects(assertAudioSamples(file('0.flac'), 'Hi-Res FLAC'), /Hi-Res FLAC/);
  await assertAudioSamples(file('1.flac'), 'Hi-Res FLAC');
});

test('audio check validates muxed AAC in local TS and fMP4 renditions and rejects video-only HLS', { skip }, async t => {
  const { run, file } = fixture(t);
  for (const name of ['mpegts', 'fmp4', 'video-only']) {
    run(['-f', 'lavfi', '-i', 'color=s=64x64:d=2',
      ...(name === 'video-only' ? ['-an'] : ['-f', 'lavfi', '-i', 'sine=d=2', '-c:a', 'aac']),
      '-c:v', 'libx264', '-g', '25', '-f', 'hls', '-hls_time', '1',
      '-hls_segment_type', name === 'fmp4' ? 'fmp4' : 'mpegts', name + '.m3u8']);
  }
  await assertAudioSamples(file('mpegts.m3u8'), '720p');
  await assertAudioSamples(file('fmp4.m3u8'), '1080p');
  await assert.rejects(assertAudioSamples(file('video-only.m3u8'), '144p'), /144p/);
});

test('audio check requires local input', async () => {
  await assert.rejects(assertAudioSamples('https://example.invalid/stream.m3u8', 'SD'), /SD.*local/);
});
