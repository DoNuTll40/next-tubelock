const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Leave room for the next few cues while keeping some context before the playhead.
export function timelineWindow(anchorMs, zoom, durationMs) {
  const spanMs = Math.min(durationMs, Math.max(250, Math.round(Math.min(durationMs, 16000) / zoom)));
  return timelineViewport(anchorMs - spanMs / 4, spanMs, durationMs);
}

export function timelineViewport(start, span, durationMs) {
  const spanMs = Math.min(durationMs, Math.max(250, Math.round(span)));
  const startMs = clamp(Math.round(start), 0, durationMs - spanMs);
  return { startMs, endMs: startMs + spanMs, spanMs };
}

// Zoom around the time under the pointer rather than the left edge.
export function zoomViewport(view, factor, fraction, durationMs, maxSpanMs = durationMs) {
  const anchor = clamp(fraction, 0, 1);
  const span = clamp(Math.round(view.spanMs / factor), 250, Math.min(durationMs, maxSpanMs));
  return timelineViewport(view.startMs + anchor * (view.spanMs - span), span, durationMs);
}

export function followPlayhead(view, time, durationMs, playing) {
  if (time < view.startMs || time > view.endMs) {
    return timelineViewport(time - view.spanMs / 4, view.spanMs, durationMs);
  }
  const guard = Math.round(view.spanMs * 0.8);
  if (playing && time > view.startMs + guard && view.endMs < durationMs) {
    return timelineViewport(time - guard, view.spanMs, durationMs);
  }
  return view;
}

export function rulerInterval(spanMs, width, labelWidth) {
  const min = spanMs * labelWidth / Math.max(width, labelWidth);
  return [50, 100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000,
    300000, 600000, 900000, 1800000, 3600000].find(step => step >= min)
    || Math.ceil(min / 3600000) * 3600000;
}

export function trimBounds(cues, index, edge, durationMs) {
  const cue = cues[index];
  // Imported SRT files can be out of order. Preserve their row indices for edits.
  let min = 0;
  let max = durationMs;
  cues.forEach((other, i) => {
    if (i === index) return;
    if (other.startMs < cue.startMs || (other.startMs === cue.startMs && i < index)) {
      min = Math.max(min, other.endMs);
    } else {
      max = Math.min(max, other.startMs);
    }
  });
  // Match the minimum duration in parseSrtCues so edits survive serialization.
  if (edge === 'startMs') max = Math.min(max, cue.endMs - 200);
  else min = Math.max(min, cue.startMs + 200);
  return min <= max ? { min, max } : null;
}

export function trimPosition(value, { min, max }) {
  if (value <= min) return min;
  if (value >= max) return max;
  return clamp(Math.round(value / 10) * 10, min, max);
}

// Audio is returned in larger, cache-aligned blocks. Resample just the visible
// interval and retain short transients even when zoomed out.
export function visiblePeaks(audio, startMs, endMs, count) {
  const { peaks } = audio;
  const scale = peaks.length / (audio.endMs - audio.startMs);
  const offset = (startMs - audio.startMs) * scale;
  const step = ((endMs - startMs) * scale) / count;
  const result = new Float32Array(count);
  for (let x = 0; x < count; x++) {
    const from = Math.max(0, Math.floor(offset + x * step));
    const to = Math.min(peaks.length, Math.ceil(offset + (x + 1) * step));
    for (let i = from; i < to; i++) result[x] = Math.max(result[x], peaks[i]);
  }
  return result;
}
