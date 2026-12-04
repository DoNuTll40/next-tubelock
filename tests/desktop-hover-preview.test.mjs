import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { compileFunction } from 'node:vm';

const source = await fs.readFile(new URL('../src/lib/hoverPreviewPreference.js', import.meta.url), 'utf8');
const body = source.replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');

function createEventSurface() {
  const listeners = new Map();
  return {
    addEventListener(type, handler, options) {
      const capture = options === true || options?.capture === true;
      const handlers = listeners.get(type) ?? new Map();
      handlers.set(handler, capture);
      listeners.set(type, handlers);
    },
    removeEventListener(type, handler, options) {
      const capture = options === true || options?.capture === true;
      const handlers = listeners.get(type);
      if (handlers?.get(handler) === capture) handlers.delete(handler);
    },
    dispatch(type, event = {}) {
      for (const handler of listeners.get(type)?.keys() ?? []) handler(event);
    },
    get listenerCount() {
      return [...listeners.values()].reduce((count, handlers) => count + handlers.size, 0);
    },
  };
}

function createFixture() {
  let hit = null;
  let focused = true;
  let lastHitTest;
  let handle = 0;
  const frames = new Map();
  const timers = new Map();
  const window = createEventSurface();
  const document = Object.assign(createEventSurface(), {
    hidden: false,
    hasFocus: () => focused,
    elementFromPoint: (x, y) => { lastHitTest = [x, y]; return hit; },
  });

  const deps = {
    window,
    document,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    requestAnimationFrame: (callback) => { frames.set(++handle, callback); return handle; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (callback) => { timers.set(++handle, callback); return handle; },
    clearTimeout: (id) => timers.delete(id),
  };
  const api = compileFunction(`${body}\nreturn { registerDesktopPreviewTarget, scheduleDesktopPreview, useIsActivePreviewOwner };`,
    Object.keys(deps))(...Object.values(deps));

  const flush = (queue) => {
    const scheduled = [...queue];
    for (const [id, callback] of scheduled) {
      if (queue.delete(id)) callback();
    }
  };

  return {
    window,
    document,
    setHit(card, control = null) {
      hit = card && { closest: (selector) => selector === '[data-hover-preview-card]' ? card : control };
    },
    setFocused(value) { focused = value; },
    get lastHitTest() { return lastHitTest; },
    get pendingWork() { return frames.size + timers.size; },
    hover() { window.dispatch('pointerover', { pointerType: 'mouse', clientX: 42, clientY: 200 }); },
    flushFrames: () => flush(frames),
    flushTimers: () => flush(timers),
    settle() { flush(frames); flush(timers); },
    register: api.registerDesktopPreviewTarget,
    recheck: api.scheduleDesktopPreview,
    isActive: api.useIsActivePreviewOwner,
  };
}

const videoLink = { hasAttribute: (name) => name === 'data-video-card-link' };
const menuControl = { hasAttribute: () => false };
const createCard = (enabled = true) => ({
  enabled,
  getAttribute(name) {
    return name === 'data-hover-preview-card' ? (this.enabled ? 'enabled' : 'disabled') : null;
  },
});

test('the clickable card link can start a preview and a menu control suppresses it', () => {
  const app = createFixture();
  const card = createCard();
  const unregister = app.register('clip', card);
  app.setHit(card, videoLink);
  app.hover();
  app.flushFrames();
  assert.equal(app.isActive('clip'), false);
  app.flushTimers();
  assert.equal(app.isActive('clip'), true);

  app.setHit(card, menuControl);
  app.hover();
  app.settle();
  assert.equal(app.isActive('clip'), false);
  unregister();
});

test('scrolling under a stationary pointer stops the old preview and settles on the new card', () => {
  const app = createFixture();
  const first = createCard();
  const second = createCard();
  app.register('first', first);
  app.register('second', second);
  app.setHit(first, videoLink);
  app.hover();
  app.settle();
  assert.equal(app.isActive('first'), true);

  app.setHit(second, videoLink);
  app.window.dispatch('scroll');
  app.flushFrames();
  assert.deepEqual(app.lastHitTest, [42, 200]);
  assert.equal(app.isActive('first'), false);
  assert.equal(app.isActive('second'), false);
  app.flushTimers();
  assert.equal(app.isActive('second'), true);
});

test('a target must still be eligible when the hover delay ends', () => {
  const app = createFixture();
  const card = createCard();
  app.register('clip', card);
  app.setHit(card, videoLink);
  app.hover();
  app.flushFrames();
  app.setHit(card, menuControl);
  app.flushTimers();
  assert.equal(app.isActive('clip'), false);
});

test('eligibility changes stop and restart the sole card under a stationary pointer', () => {
  const app = createFixture();
  const card = createCard(false);
  app.register('clip', card);
  app.setHit(card, videoLink);
  app.hover();
  app.settle();
  assert.equal(app.isActive('clip'), false);

  card.enabled = true;
  app.recheck();
  app.settle();
  assert.equal(app.isActive('clip'), true);

  card.enabled = false;
  app.recheck();
  app.settle();
  assert.equal(app.isActive('clip'), false);
});

test('visibility and focus stop previews and recheck the stationary pointer on return', () => {
  const app = createFixture();
  const card = createCard();
  app.register('clip', card);
  app.setHit(card, videoLink);
  app.hover();
  app.settle();
  assert.equal(app.isActive('clip'), true);

  app.document.hidden = true;
  app.document.dispatch('visibilitychange');
  assert.equal(app.isActive('clip'), false);
  app.document.hidden = false;
  app.document.dispatch('visibilitychange');
  app.settle();
  assert.equal(app.isActive('clip'), true);

  app.setFocused(false);
  app.window.dispatch('blur');
  assert.equal(app.isActive('clip'), false);
  app.setFocused(true);
  app.window.dispatch('focus');
  app.settle();
  assert.equal(app.isActive('clip'), true);
});

test('unregistering the final card cancels queued preview work and removes listeners', () => {
  for (const flushFrame of [false, true]) {
    const app = createFixture();
    const card = createCard();
    const unregister = app.register('clip', card);
    app.setHit(card, videoLink);
    app.hover();
    if (flushFrame) app.flushFrames();
    assert.ok(app.pendingWork > 0);
    unregister();
    assert.equal(app.window.listenerCount, 0);
    assert.equal(app.document.listenerCount, 0);
    assert.equal(app.pendingWork, 0);
    app.settle();
    assert.equal(app.isActive('clip'), false);
  }
});
