import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSourceTracks, formatSourceAudio } from '../src/lib/sourceTracks.mjs';
import { detectResolutionLabel } from '../src/lib/videoUtils.js';

test('large HEVC files keep measured dimensions and unknown tracks stay unknown', () => {
  const options = { fileSize: 5e9, codec: 'hevc' };
  assert.equal(detectResolutionLabel(1920, 1080, options), '1080p (Full HD)');
  assert.equal(detectResolutionLabel(0, 0, options), '');
  assert.equal(formatSourceAudio({}), 'รอตรวจ');
});

const skip = spawnSync('ffmpeg', ['-version']).status !== 0;
for (const [encoder, codec, audio, rate, fps] of [
  ['libx265', 'hevc', 'pcm_s16le', '60000/1001', 59.94],
  ['libx264', 'h264', 'aac', '30000/1001', 29.97],
  ['libx264', 'h264', 'none', '25', 25],
]) {
  test(`inspect ${codec} ${fps} fps with ${audio} from a local Blob`, { skip }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'source-tracks-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, audio === 'pcm_s16le' ? 'source.mov' : 'source.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=s=160x90:r=${rate}`,
      ...(audio === 'none' ? [] : ['-f', 'lavfi', '-i', 'sine=r=48000', '-c:a', audio]),
      '-t', '2', '-c:v', encoder, '-preset', 'ultrafast', file], { stdio: 'pipe' });
    const tracks = await readSourceTracks(new Blob([readFileSync(file)]));
    assert.equal(tracks.width, 160);
    assert.equal(tracks.height, 90);
    assert.equal(tracks.codec, codec);
    assert.equal(tracks.audioCodec, audio);
    assert.equal(tracks.fps, fps);
  });
}
