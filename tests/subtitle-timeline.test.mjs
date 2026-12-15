import assert from 'node:assert/strict';
import test from 'node:test';
import {
  followPlayhead, rulerInterval, timelineViewport, timelineWindow, trimBounds,
  trimPosition, visiblePeaks, zoomViewport,
} from '../src/lib/subtitleTimeline.mjs';

test('a long timeline pans independently, reaches both ends and zooms around the mouse', () => {
  const duration = 6625000;
  const panned = timelineViewport(3600000, 32000, duration);
  assert.equal(timelineViewport(-500, 32000, duration).startMs, 0);
  assert.equal(timelineViewport(duration, 32000, duration).endMs, duration);
  const zoomed = zoomViewport(panned, 2, 0.75, duration);
  assert.equal(panned.startMs + 0.75 * panned.spanMs, zoomed.startMs + 0.75 * zoomed.spanMs);
  assert.deepEqual(zoomViewport(zoomed, 0.5, 0.75, duration), panned);
  assert.deepEqual(zoomViewport(panned, 0.001, 0.5, duration), { startMs: 0, endMs: duration, spanMs: duration });
  assert.equal(zoomViewport(panned, 1000, 0.5, duration).spanMs, 250);
  assert.equal(zoomViewport(panned, 0.1, 0.75, duration, 64000).spanMs, 64000);
});

test('follow mode scrolls continuously during playback and restores context after a seek', () => {
  const view = timelineViewport(0, 10000, 60000);
  assert.equal(followPlayhead(view, 9000, 60000, false), view);
  assert.equal(followPlayhead(view, 8050, 60000, true).startMs, 50);
  assert.equal(followPlayhead(view, 8125, 60000, true).startMs, 125);
  assert.equal(followPlayhead(view, 34000, 60000, false).startMs, 31500);
  assert.equal(followPlayhead(view, 60000, 60000, true).endMs, 60000);
});

test('ruler labels remain readable from frame detail up to multi-hour zoom', () => {
  for (const span of [250, 16000, 96000, 6625000, 86400000]) {
    for (const width of [300, 1440]) {
      assert.ok(rulerInterval(span, width, 100) * width / span >= 100);
    }
  }
});

test('waveform zoom stays inside the video and preserves context before the playhead', () => {
  assert.deepEqual(timelineWindow(0, 1, 60000), { startMs: 0, endMs: 16000, spanMs: 16000 });
  assert.deepEqual(timelineWindow(20000, 2, 60000), { startMs: 18000, endMs: 26000, spanMs: 8000 });
  assert.deepEqual(timelineWindow(60000, 4, 60000), { startMs: 56000, endMs: 60000, spanMs: 4000 });
  assert.deepEqual(timelineWindow(300, 1, 750), { startMs: 0, endMs: 750, spanMs: 750 });
  assert.deepEqual(timelineWindow(0, 2, 750), { startMs: 0, endMs: 375, spanMs: 375 });
});

test('trim handles stop at the actual neighboring cues even for unsorted imported rows', () => {
  const cues = [
    { startMs: 4512, endMs: 5400 },
    { startMs: 1000, endMs: 1678 },
    { startMs: 2100, endMs: 4200 },
  ];
  const start = trimBounds(cues, 2, 'startMs', 6000);
  const end = trimBounds(cues, 2, 'endMs', 6000);
  assert.deepEqual(start, { min: 1678, max: 4000 });
  assert.deepEqual(end, { min: 2300, max: 4512 });
  assert.equal(trimPosition(-250, start), 1678);
  assert.equal(trimPosition(2076, start), 2080);
  assert.equal(trimPosition(5500, end), 4512);
  assert.equal(trimPosition(2120, end), 2300);
  assert.equal(trimPosition(4512, end), 4512);
  assert.equal(trimBounds(cues, 1, 'startMs', 6000).min, 0);
  assert.equal(trimBounds(cues, 0, 'endMs', 6000).max, 6000);
});

test('a fully blocked trim does not create a reversed or too short cue', () => {
  const cues = [{ startMs: 0, endMs: 1030 }, { startMs: 800, endMs: 1100 }];
  assert.equal(trimBounds(cues, 1, 'startMs', 5000), null);
  assert.deepEqual(trimBounds(cues, 0, 'endMs', 5000), { min: 200, max: 800 });
});

test('audio bins preserve short peaks and silence inside a larger cache block', () => {
  const audio = { startMs: 30000, endMs: 30080, peaks: Float32Array.of(1, 0.25, 0.75, 0, 0, 0, 0.5, 1) };
  assert.deepEqual([...visiblePeaks(audio, 30010, 30070, 3)], [0.75, 0, 0.5]);
  assert.deepEqual([...visiblePeaks(audio, 30020, 30040, 4)], [0.75, 0.75, 0, 0]);
});
