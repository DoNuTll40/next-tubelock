import assert from 'node:assert/strict';
import test from 'node:test';
import { createHlsNetworkActivity } from '../src/lib/hlsNetworkActivity.mjs';

function createFixture() {
  let timestamp = 2000;
  return {
    ...createHlsNetworkActivity(() => timestamp),
    advance(ms) {
      timestamp += ms;
    },
  };
}

test('HLS network history sums fragment bytes by completed second and distinguishes idle from unobserved seconds', () => {
  const activity = createFixture();
  assert.deepEqual(activity.read(), { history: Array(28).fill(null), bitrateKbps: 0 });

  activity.recordFragment({
    frag: { type: 'main', sn: 1, duration: 2, stats: { loaded: 512_000, total: 700_000 } },
    part: null,
    payload: new ArrayBuffer(1),
  });
  activity.advance(999);
  activity.recordFragment({ frag: { type: 'audio', sn: 1, duration: 2, stats: { loaded: 1024 } } });
  assert.equal(activity.read().history.at(-1), null);

  activity.advance(1);
  activity.recordFragment({ frag: { type: 'main', sn: 'initSegment', duration: 3, stats: { loaded: 512 } } });
  assert.deepEqual(activity.read(), {
    history: [...Array(27).fill(null), 501],
    bitrateKbps: 2048,
  });

  activity.advance(2000);
  assert.deepEqual(activity.read(), {
    history: [...Array(25).fill(null), 501, 0.5, 0],
    bitrateKbps: 2048,
  });
});

test('HLS network history uses payload bytes for missing loader data and ignores invalid measurements', () => {
  const activity = createFixture();
  activity.recordFragment({ frag: { stats: { total: 9999 } } });
  activity.recordFragment({ frag: { stats: { loaded: -20 } } });
  activity.recordFragment({ frag: { stats: { loaded: Number.POSITIVE_INFINITY } }, payload: new ArrayBuffer(512) });
  activity.recordFragment({ frag: { type: 'main', sn: 3, duration: 0.5 }, payload: new ArrayBuffer(1024) });
  activity.recordFragment({ frag: { type: 'main', sn: 4, duration: 0, stats: { loaded: 256 } } });

  activity.advance(1000);
  assert.equal(activity.read().history.at(-1), 1.75);
  assert.equal(activity.read().bitrateKbps, 16);
});

test('HLS network history measures each part independently and drops buckets outside the window', () => {
  const activity = createFixture();
  const frag = { type: 'main', sn: 1, duration: 2, stats: { loaded: 500_000 } };
  activity.recordFragment({ frag, part: { duration: 0.5, stats: { loaded: 1024 } } });
  activity.recordFragment({ frag, part: { duration: 0.5 }, payload: new ArrayBuffer(2048) });

  activity.advance(28_000);
  assert.deepEqual(activity.read(), {
    history: [3, ...Array(27).fill(0)],
    bitrateKbps: 33,
  });

  activity.advance(1000);
  assert.deepEqual(activity.read().history, Array(28).fill(0));
});
