import test from 'node:test';
import assert from 'node:assert/strict';
import { startupSeekTarget } from '../src/lib/hlsStartup.mjs';

function media(start, end, overrides = {}) {
  return {
    currentTime: 0, played: { length: 0 },
    buffered: { length: 1, start: () => start, end: () => end },
    ...overrides,
  };
}

test('startup can enter buffered media just ahead of the initial playhead', () => {
  assert.equal(startupSeekTarget(media(0, 4), 0), 0.03);
  assert.equal(startupSeekTarget(media(0.166, 4), 0), 0.196);
  assert.equal(startupSeekTarget(media(119, 124, { currentTime: 120 }), 120), 120.03);
});

test('startup never skips a missing segment or touches an active seek or played video', () => {
  assert.equal(startupSeekTarget(media(4, 8), 0), null);
  assert.equal(startupSeekTarget(media(0, 0.1), 0), null);
  assert.equal(startupSeekTarget(media(0, 4), 120), null);
  for (const state of [{ seeking: true }, { ended: true }, { error: {} },
    { currentTime: 1 }, { played: { length: 1 } }, { buffered: { length: 0 } }]) {
    assert.equal(startupSeekTarget(media(0, 4, state), 0), null);
  }
});
