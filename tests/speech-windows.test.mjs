import test from 'node:test';
import assert from 'node:assert/strict';
import { alignSpeech, speechChunks } from '../scripts/speech-windows.mjs';

test('skip the silent gap in #990 without shifting the next utterance', () => {
  const spans = [[184224,184960],[196960,198048],[198464,199744]];
  const chunks = speechChunks(spans, 7221, 180);
  assert.deepEqual(chunks, [
    { startSec: 183.744, endSec: 185.44 },
    { startSec: 196.48, endSec: 200.224 },
  ]);
  const next = { startMs: 197000, endMs: 198000, text: 'おはよう' };
  assert.deepEqual(alignSpeech([{ startMs: 191133, endMs: 194117, text: 'るじゃん。' }, next], spans), [next]);
});

test('quiet short replies have no language or amplitude threshold at cue validation', () => {
  for (const text of ['อืม','はい','yes','是','نعم']) {
    const cue = { startMs: 360, endMs: 2500, text };
    assert.deepEqual(alignSpeech([cue], [[640,736]]), [{ startMs: 480, endMs: 1056, text }]);
  }
  assert.deepEqual(speechChunks([], 100, 180), []);
  assert.deepEqual(alignSpeech([{ startMs: 0, endMs: 3000, text: 'x' }], []), []);
});

test('continuous speech and close pauses never overlap or exceed the chunk limit', () => {
  const chunks = speechChunks([[0,179600],[180000,550000]],550,180);
  assert.equal(chunks[0].startSec,0);
  assert.equal(chunks.at(-1).endSec,550);
  chunks.forEach(({startSec,endSec}, i) => {
    if (i) assert.equal(chunks[i-1].endSec,startSec);
    assert.ok(endSec > startSec && endSec - startSec <= 180);
  });
});
