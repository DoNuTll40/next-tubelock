import assert from 'node:assert/strict';
import test from 'node:test';
import { samplePlaybackFrames } from '../src/lib/playbackFrames.mjs';

function makeVideo(total, dropped) {
  return {
    total,
    dropped,
    getVideoPlaybackQuality() {
      return { totalVideoFrames: this.total, droppedVideoFrames: this.dropped };
    },
    requestVideoFrameCallback() {
      assert.fail('Measuring playback must not request a video frame');
    },
  };
}

test('live FPS counts displayed frames over the actual timer interval and preserves cumulative drops', () => {
  const video = makeVideo(512, 49);
  const initial = samplePlaybackFrames(video, null, 0);
  assert.equal(initial.fps, null);
  video.total += 32;
  video.dropped += 2;
  const next = samplePlaybackFrames(video, initial, 1250);
  assert.equal(next.fps, 24);
  assert.equal(next.total, 544);
  assert.equal(next.dropped, 51);
});

test('a fresh FPS baseline on return to the viewport cannot erase earlier drops', () => {
  const video = makeVideo(512, 49);
  const returned = samplePlaybackFrames(video, null, 3000);
  video.total += 24;
  const visible = samplePlaybackFrames(video, returned, 4000);
  assert.equal(visible.fps, 24);
  assert.equal(visible.dropped, 49);
  video.total += 24;
  video.dropped += 24;
  assert.equal(samplePlaybackFrames(video, visible, 5000).fps, 0);
});

test('pause, seek, counter resets and duplicate timestamps do not produce spurious FPS', () => {
  const video = makeVideo(500, 6);
  const first = samplePlaybackFrames(video, null, 1000);
  for (const state of ['paused', 'seeking']) {
    video[state] = true;
    const interrupted = samplePlaybackFrames(video, first, 2000);
    assert.equal(interrupted.fps, null);
    video[state] = false;
    assert.equal(samplePlaybackFrames(video, interrupted, 3000).fps, null);
  }
  assert.equal(samplePlaybackFrames(video, first, 1000).fps, null);
  assert.equal(samplePlaybackFrames(makeVideo(7, 0), first, 2000).fps, null);
  assert.equal(samplePlaybackFrames(makeVideo(524, 2), first, 2000).fps, null);
});

test('legacy counters supply both counts and missing metrics stay unknown', () => {
  const legacy = { webkitDecodedFrameCount: 99, webkitDroppedFrameCount: 3 };
  const first = samplePlaybackFrames(legacy, null, 0);
  legacy.webkitDecodedFrameCount += 30;
  assert.equal(samplePlaybackFrames(legacy, first, 1000).fps, 30);
  const missing = samplePlaybackFrames({}, first, 1000);
  assert.equal(missing.fps, null);
  assert.equal(missing.total, null);
  assert.equal(missing.dropped, null);
});
