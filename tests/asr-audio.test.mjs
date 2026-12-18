import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { canReuseSubtitleAudio, prepareSubtitleAudio, sliceAudioToMp3Chunk } from '../scripts/asr-audio.mjs';

test('reject a header-only MP3 and reuse its validated replacement', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitle-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cachePath = path.join(dir, 'audio.mp3');
  const seekAudioPath = path.join(dir, 'seek.wav');
  const source = path.join(dir, 'pcm.wav');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=d=1','-ar','48000','-ac','2',source]);
  execFileSync('ffmpeg', ['-v','error','-i',source,'-t','0','-ar','16000','-b:a','32k',cachePath]);
  assert.equal(await canReuseSubtitleAudio(cachePath), false);
  await prepareSubtitleAudio({ source, seekAudioPath, cachePath });
  assert.equal(await canReuseSubtitleAudio(cachePath), true);
});

test('audio-only mode extracts unboosted audio.mp3 without creating boosted WAV', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-only-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cachePath = path.join(dir, 'audio.mp3');
  const source = path.join(dir, 'pcm.wav');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=d=1','-ar','48000','-ac','2',source]);
  await prepareSubtitleAudio({ source, seekAudioPath: null, cachePath });
  assert.equal(await canReuseSubtitleAudio(cachePath), true);
});

const rate = 16000;
function decode(file) {
  const bytes = execFileSync('ffmpeg', [
    '-v', 'error', '-i', file, '-f', 'f32le', 'pipe:1',
  ]);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

function rms(samples, start, end) {
  const window = samples.subarray(start * rate, end * rate);
  return Math.sqrt(window.reduce((sum, sample) => sum + sample ** 2, 0) / window.length);
}

function peak(samples) {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
}

test('both short clips and resumed chunks are sliced from the processed WAV', async () => {
  const worker = fs.readFileSync(new URL('../scripts/audio-subtitle-worker.js', import.meta.url), 'utf8');
  const fn = worker.match(/^async function buildAsrAudioChunks\([^]*?^\}\r?$/m)[0];
  const slices = [];
  const deps = {
    path, ASR_CHUNK_SECONDS: 900, TRANSCRIBE_MODEL: 'test', formatDurationShort: String,
    sliceAudioToMp3Chunk: async (source, start, length) => slices.push([source, start, length]),
  };
  const build = compileFunction(fn + '\nreturn buildAsrAudioChunks;', Object.keys(deps))(...Object.values(deps));
  const logger = { log() {} };
  const [short] = await build('speech.wav', 'temp', 20, logger);
  assert.equal(short.path, path.join('temp', 'chunk_001.mp3'));
  const resumed = await build('speech.wav', 'temp', 930, logger, { skipChunkIndexes: new Set([1]) });
  assert.equal(resumed[0].skipped, true);
  assert.deepEqual(slices, [['speech.wav', 0, 20], ['speech.wav', 900, 30]]);
});

test('ASR lifts quiet audio once, protects peaks and keeps subtitle timing on fresh and cached runs', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-level-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'input.wav');
  const seekAudioPath = path.join(dir, 'speech.wav');
  const cachePath = path.join(dir, 'audio.mp3');
  const clip = path.join(dir, 'chunk.mp3');
  const input = new Float32Array(7 * rate);
  // Silence, whisper-level speech, normal voice, loud tone and low background.
  for (let i = rate; i < input.length; i++) {
    const sec = i / rate;
    const level = sec < 3 ? -43 : sec < 4 ? -12 : sec < 5 ? -0.2 : -75;
    input[i] = 10 ** (level / 20) * Math.sin(2 * Math.PI * 400 * sec);
  }
  execFileSync('ffmpeg', ['-v','error','-f','f32le','-ar',String(rate),'-ac','1','-i','pipe:0',
    '-af','pan=stereo|c0=c0|c1=c0','-ar','48000',source], { input: Buffer.from(input.buffer) });

  await prepareSubtitleAudio({ source, seekAudioPath, cachePath });
  const saved = fs.readFileSync(cachePath);
  const cache = decode(cachePath);
  const gain = (result, reference, start, end) =>
    20 * Math.log10(rms(result, start, end) / rms(reference, start, end));
  assert.ok(Math.abs(gain(cache, input, 2, 2.8)) < 1);
  for (const cached of [false, true]) {
    if (cached) await prepareSubtitleAudio({ source: cachePath, seekAudioPath });
    const speech = decode(seekAudioPath);
    const reference = cached ? cache : input;
    const quiet = gain(speech, reference, 2, 2.8);
    const normal = gain(speech, reference, 3.5, 3.8);
    const floor = gain(speech, reference, 6.6, 6.9);
    t.diagnostic(JSON.stringify({cached,quiet,normal,floor,peak:peak(speech),samples:speech.length}));
    assert.equal(speech.length, input.length);
    assert.ok(quiet > 3.5 && quiet < 4.5);
    assert.ok(Math.abs(normal) < 0.5);
    assert.ok(floor < 1);
    assert.ok(peak(speech) <= 0.709);
    assert.equal(peak(speech.subarray(0, rate / 2)), 0);
    await sliceAudioToMp3Chunk(seekAudioPath, 0, 7, clip);
    const asr = decode(clip);
    t.diagnostic(JSON.stringify({encodedGain:gain(asr, reference, 2, 2.8), encodedPeak:peak(asr)}));
    assert.equal(asr.length, input.length);
    assert.ok(peak(asr) < 1);
    assert.ok(gain(asr, reference, 2, 2.8) > 3);
    await sliceAudioToMp3Chunk(seekAudioPath, 0.5, 2, clip);
    const sub = decode(clip);
    assert.equal(sub.length, 2 * rate);
    const onset = sub.findIndex(x => Math.abs(x) > 0.004);
    assert.ok(Math.abs(onset - rate / 2) < 16, 'speech onset within 1ms of original');
  }
  assert.deepEqual(fs.readFileSync(cachePath), saved);
});
