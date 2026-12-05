import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { registerMuxedHlsTail } from '../src/lib/hlsVideoTail.mjs';

const events = {
  BUFFER_RESET: 'buffer-reset',
  BUFFER_CREATED: 'buffer-created',
  BUFFER_FLUSHING: 'buffer-flushing',
  ERROR: 'error-report',
  FRAG_BUFFERED: 'fragment-buffered',
  BUFFER_EOS: 'buffer-eos',
};
const noAppendProgress = 'bufferAppendNoProgress';

function makeHls({ tracks = { audiovideo: {} }, live = false } = {}) {
  const hls = new EventEmitter();
  const eos = [];
  hls.levels = [{ details: { live } }];
  hls.trigger = (event, data) => hls.emit(event, event, data);
  hls.on(events.BUFFER_EOS, (_event, data) => eos.push(data));
  registerMuxedHlsTail(hls, events, noAppendProgress);
  hls.trigger(events.BUFFER_CREATED, { tracks });
  return { hls, eos };
}

test('signals muxed EOS after the final no-progress append completes', () => {
  const { hls, eos } = makeHls();
  const frag = { type: 'main', level: 0, endList: true };
  hls.trigger(events.ERROR, { details: noAppendProgress, fatal: false, frag });
  hls.trigger(events.FRAG_BUFFERED, { frag: { ...frag } });
  assert.deepEqual(eos, []);

  hls.trigger(events.FRAG_BUFFERED, { frag });
  hls.trigger(events.FRAG_BUFFERED, { frag });
  assert.deepEqual(eos, [{ type: 'audiovideo' }]);
});

test('waits for an earlier fragment retry to finish before signaling EOS', () => {
  const { hls, eos } = makeHls();
  const final = { type: 'main', level: 0, endList: true, start: 120 };
  const previous = { type: 'main', level: 0, start: 116 };
  hls.inFlightFragments = { main: { state: 'FRAG_LOADING', frag: previous } };
  hls.trigger(events.ERROR, { details: noAppendProgress, fatal: false, frag: final });
  hls.trigger(events.FRAG_BUFFERED, { frag: final });
  assert.deepEqual(eos, []);

  hls.inFlightFragments.main.state = 'IDLE';
  hls.trigger(events.FRAG_BUFFERED, { frag: previous });
  assert.deepEqual(eos, [{ type: 'audiovideo' }]);
});

test('forgets a pending EOS when the final fragment is flushed', () => {
  const { hls, eos } = makeHls();
  const frag = { type: 'main', level: 0, endList: true, start: 120 };
  hls.trigger(events.ERROR, { details: noAppendProgress, fatal: false, frag });
  hls.trigger(events.BUFFER_FLUSHING, { endOffset: Infinity });
  hls.trigger(events.FRAG_BUFFERED, { frag });
  assert.deepEqual(eos, []);
});

test('preserves the normal finalization path for live, split tracks, and ordinary fragments', () => {
  for (const [options, changes] of [
    [{ live: true }, {}],
    [{ tracks: { video: {}, audio: {} } }, {}],
    [{}, { endList: false }],
    [{}, { gap: true }],
  ]) {
    const { hls, eos } = makeHls(options);
    const frag = { type: 'main', level: 0, endList: true, ...changes };
    hls.trigger(events.ERROR, { details: noAppendProgress, fatal: false, frag });
    hls.trigger(events.FRAG_BUFFERED, { frag });
    assert.deepEqual(eos, []);
  }
});
