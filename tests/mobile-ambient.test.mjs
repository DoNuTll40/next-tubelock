import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileAmbient } from '../src/lib/mobileAmbient.mjs';

function canvasWithContext(filtered = true) {
  const ownerDocument = { createElement: () => canvasWithContext(filtered) };
  const canvas = { width: 48, height: 27, ownerDocument };
  const ctx = {
    canvas, draws: [],
    clearRect() {}, save() {}, restore() {},
    drawImage(input) { this.draws.push(input); },
  };
  if (filtered) ctx.filter = 'none';
  canvas.getContext = () => ctx;
  return canvas;
}

test('mobile blur stays offscreen and rotation stops the blend without sampling the source again', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const canvas = canvasWithContext();
  const ctx = canvas.getContext('2d');
  const transitions = [];
  const ambient = createMobileAmbient(canvas, { blur: 60, color: 'brightness(0.9)' }, value => transitions.push(value));
  let samples = 0;
  const paint = () => { samples++; };
  ambient.draw(paint, 960, false);
  assert.equal(ctx.filter, 'none');
  assert.equal(ctx.draws[0].getContext('2d').filter, 'blur(3px) brightness(0.9)');
  assert.equal(transitions.length, 0);
  ambient.draw(paint, 960, true);
  now = 120;
  t.mock.timers.tick(now);
  ambient.stop();
  const stopped = ctx.draws.length;
  assert.equal(transitions.at(-1).end, 120);
  now = 1200;
  t.mock.timers.tick(now);
  assert.equal(ctx.draws.length, stopped);
  assert.equal(samples, 2);
  ambient.draw(paint, 1440, true);
  now += 500;
  t.mock.timers.tick(500);
  assert.equal(ctx.draws.at(-1).getContext('2d').filter, 'blur(2px) brightness(0.9)');
  assert.equal(samples, 3);
});

test('no canvas filter uses a small input and missing contexts disable the effect safely', () => {
  const canvas = canvasWithContext(false);
  const ambient = createMobileAmbient(canvas, {});
  let size;
  ambient.draw((ctx, w, h) => { size = [w, h]; }, 914, false);
  assert.deepEqual(size, [6, 4]);
  assert.equal(canvas.getContext('2d').draws.length, 1);
  assert.equal(createMobileAmbient({ ...canvas, getContext: () => null }, {}), null);
});
