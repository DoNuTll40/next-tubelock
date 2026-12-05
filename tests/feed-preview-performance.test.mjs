import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchVideoPreviewClient,
  getCachedPreviewPayload,
  invalidatePreviewPayload,
  registerMobilePreviewTarget,
  stopMobileFeedPreview,
} from '../src/lib/hoverPreviewPreference.js';

test('mobile scroll bursts keep one settle timer and navigation cancels pending selection', (t) => {
  let now = 0;
  let timersCreated = 0;
  const timers = new Map();
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (onTimeout, delay) => {
    timers.set(++timersCreated, { at: now + delay, onTimeout });
    return timersCreated;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id));

  const browserWindow = new EventTarget();
  browserWindow.innerHeight = 800;
  browserWindow.location = { pathname: '/' };
  browserWindow.matchMedia = () => ({ matches: false });
  let onIntersection;
  const browserGlobals = {
    window: browserWindow,
    document: new EventTarget(),
    localStorage: { getItem: () => null },
    IntersectionObserver: class {
      constructor(callback) { onIntersection = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  };
  for (const [key, value] of Object.entries(browserGlobals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }

  const advance = (duration) => {
    const end = now + duration;
    for (const [id, { at, onTimeout }] of timers) {
      if (at > end) break;
      now = at;
      timers.delete(id);
      onTimeout();
    }
    now = end;
  };
  let layoutReads = 0;
  const element = {
    isConnected: true,
    getBoundingClientRect() {
      layoutReads++;
      return { top: 220, bottom: 460, height: 240 };
    },
  };
  const unregister = registerMobilePreviewTarget('feed-test', element);
  try {
    onIntersection([{ target: element, isIntersecting: true, intersectionRatio: 1 }]);
    for (let index = 0; index < 18; index++) {
      advance(16);
      browserWindow.dispatchEvent(new Event('scroll'));
    }
    assert.equal(timersCreated, 1);
    advance(379);
    assert.equal(layoutReads, 0);
    advance(1);
    assert.equal(layoutReads, 1);
    assert.equal(timersCreated, 2);

    browserWindow.dispatchEvent(new Event('touchmove'));
    stopMobileFeedPreview();
    advance(400);
    assert.equal(layoutReads, 1);
  } finally {
    unregister();
  }
});

test('an aborted low-priority preview request does not block or replace the next preview', async (t) => {
  const videoId = 'preview-abort-test';
  const first = new AbortController();
  const second = new AbortController();
  const requests = [];
  t.after(() => invalidatePreviewPayload(videoId));
  t.mock.method(globalThis, 'fetch', (_url, { signal, priority }) => {
    assert.equal(priority, 'low');
    return new Promise((resolve) => requests.push({ signal, resolve }));
  });

  const pending = fetchVideoPreviewClient(videoId, { signal: first.signal });
  assert.equal(fetchVideoPreviewClient(videoId, { signal: first.signal }), pending);
  first.abort();
  const next = fetchVideoPreviewClient(videoId, { signal: second.signal });
  assert.notEqual(next, pending);
  assert.equal(requests[0].signal.aborted, true);

  const freshPayload = { available: true, mode: 'mp4', url: '/new-preview.mp4' };
  requests[1].resolve(Response.json(freshPayload));
  assert.deepEqual(await next, freshPayload);
  requests[0].resolve(Response.json({ available: false }));
  assert.deepEqual(await pending, { available: false });
  assert.deepEqual(getCachedPreviewPayload(videoId), freshPayload);
});
