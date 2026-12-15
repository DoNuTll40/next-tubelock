import assert from 'node:assert/strict';
import test from 'node:test';
import { findQuickInsertRange, suggestInsertRange, validateInsert } from '../src/lib/subtitleInsert.mjs';
import { cuesToSrt, parseSrtCues } from '../src/lib/subtitleUtils.js';

const cue = (startMs, endMs) => ({ startMs, endMs });

test('insert starts at the playhead, clipped at the next cue or end of video', () => {
  assert.deepEqual(suggestInsertRange([], 250, 10000), cue(250, 2250));
  assert.deepEqual(suggestInsertRange([cue(1800, 2550)], 1250, 10000), cue(1250, 1800));
  assert.deepEqual(suggestInsertRange([], 4300, 5000), cue(4300, 5000));
  assert.deepEqual(suggestInsertRange([], 5000, 5000), cue(3000, 5000));
});

test('nearest gap wins, including unsorted or overlapping cues and ties', () => {
  const cues = Object.freeze([cue(7000, 9500), cue(2000, 4000), cue(3500, 6000)]);
  assert.deepEqual(suggestInsertRange(cues, 2100, 10000), cue(0, 2000));
  assert.deepEqual(suggestInsertRange(cues, 4000, 10000), cue(6000, 7000));
  assert.deepEqual(suggestInsertRange(cues, 5999, 10000), cue(6000, 7000));
  assert.deepEqual(suggestInsertRange(cues, 9700, 10000), cue(9700, 10000));
});

test('a fully occupied track cannot be extended and 200 ms is the minimum gap', () => {
  assert.equal(suggestInsertRange([cue(0, 4000)], 0, 4000), null);
  assert.equal(suggestInsertRange([cue(0, 3801)], 3900, 4000), null);
  assert.deepEqual(suggestInsertRange([cue(0, 3800)], 3900, 4000), cue(3800, 4000));
  assert.equal(suggestInsertRange([cue(199, 8000)], 0, 4000), null);
  assert.equal(suggestInsertRange([cue(0, 1000), cue(1199, 2000)], 1100, 2000), null);
});

const draft = { start: '00:00:01,000', end: '00:00:01.200', text: ' Hello\nสวัสดี ' };
const track = [{ ...cue(0, 1000), text: 'a' }, { ...cue(1200, 1900), text: 'b' }];

test('insert permits touching boundaries and the multilingual cue survives SRT serialization', () => {
  const result = validateInsert(draft, track, 2000);
  assert.deepEqual(result.cue, { ...cue(1000, 1200), text: 'Hello\nสวัสดี' });
  const updated = [track[0], result.cue, track[1]];
  assert.deepEqual(parseSrtCues(cuesToSrt(updated)), updated);
});

test('rejects overlap, invalid timestamps, reversed or short cues, out-of-range and empty text', () => {
  for (const override of [
    { start: '00:00:00,999' }, { end: '00:00:01,201' }, { start: '00:00:60,001' },
    { start: 'bad' }, { end: '00:00:00,800' }, { end: '00:00:01,199' },
    { start: '00:00:01,900', end: '00:00:02,200' }, { text: ' \n ' },
    { text: '00:00:01,200 --> 00:00:01,800\nMore' },
  ]) {
    assert.ok(validateInsert({ ...draft, ...override }, track, 2000).error);
  }
});

test('quick insert places at playhead when free, or right after selected cue when playhead is occupied', () => {
  const cues = [cue(1000, 3000), cue(6000, 8000)];
  // Playhead in empty space -> inserts right at playhead.
  assert.deepEqual(findQuickInsertRange(cues, 3500, cues[0], 10000), cue(3500, 5500));
  // Playhead inside cue #1 -> inserts immediately after selected cue #1.
  assert.deepEqual(findQuickInsertRange(cues, 1500, cues[0], 10000), cue(3000, 5000));
  // Playhead inside cue #2 -> inserts immediately after selected cue #2, clipped to video end.
  assert.deepEqual(findQuickInsertRange(cues, 7000, cues[1], 9000), cue(8000, 9000));
});
