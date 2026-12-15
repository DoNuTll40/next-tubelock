import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSplitSize, subtitleSplitBounds } from '../src/lib/subtitleLayout.mjs';

test('split widths scale with the window, keeping space for both columns', () => {
  const limits = subtitleSplitBounds('columns', false, 1500);
  assert.deepEqual(limits, { min: 420, max: 1080, initial: 825 });
  assert.equal(resolveSplitSize(limits, 0.4, 1500), 600);
  const smaller = subtitleSplitBounds('columns', false, 740);
  assert.equal(resolveSplitSize(smaller, 0.4, 740), 340);
  assert.equal(resolveSplitSize(smaller, 0.72, 740), 435);
});

test('the waveform and inspector cannot squeeze the list or each other out of view', () => {
  const wave = subtitleSplitBounds('timeline', false, 465);
  assert.equal(wave.initial, 52);
  assert.equal(resolveSplitSize(wave, 1), 30);
  assert.equal(resolveSplitSize(wave, 999), 165);
  const inspector = subtitleSplitBounds('inspector', false, 258);
  assert.equal(resolveSplitSize(inspector, 550), 150);
  assert.equal(resolveSplitSize(inspector, 5), 140);
});

test('invalid local preferences fall back to defaults and compact displays keep usable bounds', () => {
  for (const kind of ['columns', 'timeline', 'inspector']) {
    for (const mobile of [true, false]) {
      const limits = subtitleSplitBounds(kind, mobile, 760);
      for (const saved of [null, NaN, 0, -20, Infinity]) assert.equal(resolveSplitSize(limits, saved), limits.initial);
      assert.ok(limits.min <= limits.initial && limits.initial <= limits.max);
    }
  }
  const stacked = subtitleSplitBounds('columns', true, 844);
  assert.equal(stacked.initial, 228);
  assert.equal(resolveSplitSize(stacked, 700), 480);
  assert.equal(resolveSplitSize(subtitleSplitBounds('timeline', false, 180), 360), 30);
});
