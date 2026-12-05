// A muxed SourceBuffer reports the intersection of its video and audio ranges
// until EOS. A final fragment with only video can append successfully without
// extending that intersection, so hls.js may never signal EOS on its own.
const ACTIVE_FRAGMENT_STATES = new Set([
  'KEY_LOADING', 'FRAG_LOADING', 'FRAG_LOADING_WAITING_RETRY', 'PARSING', 'PARSED',
]);

export function registerMuxedHlsTail(hls, events, noAppendProgress) {
  let isMuxedOnly = false;
  let finalAppend = null;
  let finalAppendCompleted = false;

  function clearFinalAppend() {
    finalAppend = null;
    finalAppendCompleted = false;
  }

  hls.on(events.BUFFER_RESET, () => {
    isMuxedOnly = false;
    clearFinalAppend();
  });

  hls.on(events.BUFFER_CREATED, (_event, { tracks }) => {
    isMuxedOnly = Boolean(tracks.audiovideo) && Object.keys(tracks).length === 1;
    clearFinalAppend();
  });

  hls.on(events.BUFFER_FLUSHING, (_event, { endOffset }) => {
    if (finalAppend && endOffset > finalAppend.start) clearFinalAppend();
  });

  hls.on(events.ERROR, (_event, { details, fatal, frag }) => {
    if (isMuxedOnly && !fatal && details === noAppendProgress &&
        frag?.type === 'main' && frag.endList && !frag.gap) {
      finalAppend = frag;
      finalAppendCompleted = false;
    }
  });

  hls.on(events.FRAG_BUFFERED, (_event, { frag, part }) => {
    if (!isMuxedOnly || !finalAppend || frag?.type !== 'main' || part) return;
    if (frag === finalAppend) finalAppendCompleted = true;
    if (!finalAppendCompleted) return;

    // A retry queued during the final append can reopen an ended MediaSource.
    if (ACTIVE_FRAGMENT_STATES.has(hls.inFlightFragments?.main?.state)) return;

    const playlist = hls.levels[finalAppend.level]?.details ?? hls.latestLevelDetails;
    clearFinalAppend();
    if (playlist?.live === false && !hls.bufferedToEnd) {
      hls.trigger(events.BUFFER_EOS, { type: 'audiovideo' });
    }
  });
}
