import assert from 'node:assert/strict';
import test from 'node:test';
import {
  followPlayhead, moveBounds, pickComparisonTrack, resolveFreeMove, rulerInterval, snapEdge, snapMoveRange,
  syncPartnerCueTiming, timelineViewport, timelineWindow, trimBounds,
  trimPosition, visiblePeaks, visibleWaveform, zoomViewport,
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

test('moveBounds preserves cue duration and stops at neighboring cues or clip bounds', () => {
  const cues = [
    { startMs: 4500, endMs: 5400 },
    { startMs: 1000, endMs: 1700 },
    { startMs: 2100, endMs: 3100 },
  ];
  // Middle cue (index 2, length 1000) can slide between 1700 and 4500 - 1000 = 3500.
  assert.deepEqual(moveBounds(cues, 2, 6000), { min: 1700, max: 3500, length: 1000 });
  // First cue (index 1, length 700) can slide from 0 to 2100 - 700 = 1400.
  assert.deepEqual(moveBounds(cues, 1, 6000), { min: 0, max: 1400, length: 700 });
  // Last cue (index 0, length 900) can slide from 3100 to 6000 - 900 = 5100.
  assert.deepEqual(moveBounds(cues, 0, 6000), { min: 3100, max: 5100, length: 900 });
  // Overlapping imported cue returns null instead of inventing an invalid move range.
  const overlapping = [{ startMs: 0, endMs: 1500 }, { startMs: 1000, endMs: 2000 }];
  assert.equal(moveBounds(overlapping, 1, 2200), null);
});

test('syncPartnerCueTiming syncs exact or unique 1-to-1 overlapping cues without colliding', () => {
  const en = [
    { startMs: 6400, endMs: 7300, text: 'We made...' },
    { startMs: 10200, endMs: 11200, text: 'That we know...' },
  ];
  // Exact match updates start/end cleanly while preserving text.
  const exact = syncPartnerCueTiming(en, { startMs: 10200, endMs: 11200 }, { startMs: 10000, endMs: 11500 }, 20000);
  assert.deepEqual(exact[1], { startMs: 10000, endMs: 11500, text: 'That we know...' });
  // Slight existing offset still finds the unique 1-to-1 overlapping cue and brings it into sync.
  const offset = syncPartnerCueTiming(en, { startMs: 6400, endMs: 7760 }, { startMs: 6200, endMs: 7900 }, 20000);
  assert.deepEqual(offset[0], { startMs: 6200, endMs: 7900, text: 'We made...' });
  // Clamps cleanly against neighbor cues on the partner track.
  const clamped = syncPartnerCueTiming(en, { startMs: 6400, endMs: 7300 }, { startMs: 6400, endMs: 10800 }, 20000);
  assert.deepEqual(clamped[0], { startMs: 6400, endMs: 10200, text: 'We made...' });
  // Skips safely when a single cue overlaps two split cues on the partner track.
  const split = [
    { startMs: 1000, endMs: 2000, text: 'Part 1' },
    { startMs: 2000, endMs: 3000, text: 'Part 2' },
  ];
  assert.equal(syncPartnerCueTiming(split, { startMs: 1000, endMs: 3000 }, { startMs: 1200, endMs: 3200 }, 5000), null);
});

test('magnetic snap catches playhead and clip edges within threshold and cross-cue move jumps cleanly', () => {
  assert.deepEqual(snapEdge(12040, [0, 12000, 13100], 80), { value: 12000, snapped: 12000 });
  assert.deepEqual(snapEdge(12200, [0, 12000, 13100], 80), { value: 12200, snapped: null });
  // Moving a 1000ms clip whose end is near 13100 snaps its end edge to 13100.
  assert.deepEqual(snapMoveRange(12060, 1000, [13100], 80), { startMs: 12100, snapped: 13100 });

  const cues = [
    { startMs: 2000, endMs: 3000 },
    { startMs: 5000, endMs: 6000 },
    { startMs: 9000, endMs: 10000 },
  ];
  // Drag cue #3 across cue #2 into the gap before cue #1.
  assert.deepEqual(resolveFreeMove(cues, 2, 500, 1000, 15000), { startMs: 500, endMs: 1500 });
  // Drag cue #1 across cue #2 into the gap after cue #2.
  assert.deepEqual(resolveFreeMove(cues, 0, 6500, 1000, 15000), { startMs: 6500, endMs: 7500 });
  // Dropping on top of cue #2 snaps to the closest free side without overlapping.
  assert.deepEqual(resolveFreeMove(cues, 2, 5600, 1000, 15000), { startMs: 6000, endMs: 7000 });
  assert.deepEqual(resolveFreeMove(cues, 2, 4700, 1000, 15000), { startMs: 4000, endMs: 5000 });
});

test('pickComparisonTrack always pairs non-original languages with the original track', () => {
  const tracks = [
    { id: 'original', label: 'อังกฤษ (ต้นฉบับ)', lang: 'en', srt: '1\n00:00:01,000 --> 00:00:02,000\nHi' },
    { id: 'th', label: 'ไทย (แปลอัตโนมัติ)', lang: 'th', isAutoTranslate: true, srt: '1\n00:00:01,000 --> 00:00:02,000\nหวัดดี' },
    { id: 'sub_ja', label: 'ญี่ปุ่น', lang: 'ja', srt: '1\n00:00:01,000 --> 00:00:02,000\nこんにちは' },
  ];
  // Editing Thai or Japanese always compares against English (original).
  assert.equal(pickComparisonTrack(tracks, 1), tracks[0]);
  assert.equal(pickComparisonTrack(tracks, 2), tracks[0]);
  // Editing English (original) compares against preferred secondary track (or first non-original).
  assert.equal(pickComparisonTrack(tracks, 0, 2), tracks[2]);
  assert.equal(pickComparisonTrack(tracks, 0), tracks[1]);
  // Still recognizes the original track by label even if id/isOriginal were cleared.
  const edited = [
    { id: 'en', label: 'อังกฤษ (ต้นฉบับ)', lang: 'en', isOriginal: false, srt: '1\n00:00:01,000 --> 00:00:02,000\nHi' },
    tracks[1],
    tracks[2],
  ];
  assert.equal(pickComparisonTrack(edited, 2), edited[0]);
});

test('audio bins preserve short peaks and silence inside a larger cache block', () => {
  const audio = {
    startMs: 30000,
    endMs: 30080,
    peaks: Float32Array.of(1, 0.25, 0.75, 0, 0, 0, 0.5, 1),
    rms: Float32Array.of(0.5, 0.1, 0.4, 0, 0, 0, 0.2, 0.6),
  };
  assert.deepEqual([...visiblePeaks(audio, 30010, 30070, 3)], [0.75, 0, 0.5]);
  assert.deepEqual([...visiblePeaks(audio, 30020, 30040, 4)], [0.75, 0.75, 0, 0]);
  // Non-overlapping windows keep narrow valleys intact when bins > pixels.
  const valley = { startMs: 0, endMs: 30, peaks: Float32Array.of(0.9, 0.1, 0.9) };
  assert.ok(visiblePeaks(valley, 0, 30, 3)[1] < 0.2);
  // Zoomed waveform interpolates smoothly between adjacent bins and keeps RMS.
  const zoomed = visibleWaveform(audio, 30020, 30040, 4);
  assert.ok(zoomed.peaks[1] > 0.3 && zoomed.peaks[1] < 0.75);
  assert.ok(zoomed.rms[0] > 0.3 && zoomed.rms[3] < 0.05);
});
