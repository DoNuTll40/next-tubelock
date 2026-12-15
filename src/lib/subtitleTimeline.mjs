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

export function moveBounds(cues, index, durationMs) {
  const cue = cues[index];
  if (!cue) return null;
  const length = cue.endMs - cue.startMs;
  if (length <= 0) return null;
  let min = 0;
  let maxEnd = durationMs;
  cues.forEach((other, i) => {
    if (i === index) return;
    if (other.startMs < cue.startMs || (other.startMs === cue.startMs && i < index)) {
      min = Math.max(min, other.endMs);
    } else {
      maxEnd = Math.min(maxEnd, other.startMs);
    }
  });
  const max = maxEnd - length;
  return min <= max ? { min, max, length } : null;
}

// Match a single corresponding cue on another language track (exact timing first,
// otherwise a unique >=50% 1-to-1 overlap) and update its start/end safely without
// colliding with neighbors on that track.
export function syncPartnerCueTiming(partnerCues, prevCue, nextCue, durationMs = Infinity) {
  if (!Array.isArray(partnerCues) || !partnerCues.length || !prevCue || !nextCue) return null;
  let matchIdx = partnerCues.findIndex(
    (c) => c.startMs === prevCue.startMs && c.endMs === prevCue.endMs
  );
  if (matchIdx < 0) {
    const prevLen = Math.max(1, prevCue.endMs - prevCue.startMs);
    const overlapping = [];
    for (let i = 0; i < partnerCues.length; i++) {
      const c = partnerCues[i];
      const overlap = Math.min(c.endMs, prevCue.endMs) - Math.max(c.startMs, prevCue.startMs);
      const minLen = Math.min(prevLen, Math.max(1, c.endMs - c.startMs));
      if (overlap > 0 && overlap >= minLen * 0.5) overlapping.push(i);
    }
    if (overlapping.length === 1) matchIdx = overlapping[0];
  }
  if (matchIdx < 0) return null;

  const target = partnerCues[matchIdx];
  let min = 0;
  let max = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : Infinity;
  partnerCues.forEach((other, i) => {
    if (i === matchIdx) return;
    if (other.startMs < target.startMs || (other.startMs === target.startMs && i < matchIdx)) {
      min = Math.max(min, other.endMs);
    } else {
      max = Math.min(max, other.startMs);
    }
  });

  const rawStart = Math.max(0, Math.round(nextCue.startMs));
  const rawEnd = Math.min(
    Number.isFinite(durationMs) && durationMs > 0 ? durationMs : Infinity,
    Math.round(nextCue.endMs)
  );
  const freeAcross = rawEnd - rawStart >= 200 && !hasCueOverlap(partnerCues, matchIdx, rawStart, rawEnd);
  const startMs = freeAcross ? rawStart : Math.max(min, rawStart);
  const endMs = freeAcross ? rawEnd : Math.min(max, rawEnd);
  if (endMs - startMs < 200) return null;
  if (startMs === target.startMs && endMs === target.endMs) return null;

  const updated = partnerCues.slice();
  updated[matchIdx] = { ...target, startMs, endMs };
  return updated;
}

export function snapEdge(value, targets, thresholdMs) {
  if (!targets?.length || !(thresholdMs > 0)) return { value, snapped: null };
  let best = null;
  let bestDist = thresholdMs;
  for (const target of targets) {
    const dist = Math.abs(value - target);
    if (dist <= bestDist) {
      bestDist = dist;
      best = target;
    }
  }
  return best !== null ? { value: best, snapped: best } : { value, snapped: null };
}

export function snapMoveRange(startMs, length, targets, thresholdMs) {
  if (!targets?.length || !(thresholdMs > 0)) return { startMs, snapped: null };
  let bestStart = startMs;
  let bestSnap = null;
  let bestDist = thresholdMs;
  for (const target of targets) {
    const startDist = Math.abs(startMs - target);
    if (startDist <= bestDist) {
      bestDist = startDist;
      bestStart = target;
      bestSnap = target;
    }
    const endDist = Math.abs(startMs + length - target);
    if (endDist <= bestDist) {
      bestDist = endDist;
      bestStart = target - length;
      bestSnap = target;
    }
  }
  return { startMs: bestStart, snapped: bestSnap };
}

export function hasCueOverlap(cues, excludeIndex, startMs, endMs) {
  for (let i = 0; i < cues.length; i++) {
    if (i === excludeIndex) continue;
    if (cues[i].startMs < endMs && cues[i].endMs > startMs) return true;
  }
  return false;
}

// Resolve a cross-cue drag destination while preserving cue duration.
// Returns the exact desired slot when free, or the closest non-overlapping gap
// that fits the clip across the entire timeline.
export function resolveFreeMove(cues, index, desiredStartMs, length, durationMs) {
  if (length <= 0) return null;
  const limit = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : Infinity;
  const maxStart = Math.max(0, limit - length);
  const desired = clamp(Math.round(desiredStartMs), 0, maxStart);
  if (!hasCueOverlap(cues, index, desired, desired + length)) {
    return { startMs: desired, endMs: desired + length };
  }

  const others = cues
    .filter((_, i) => i !== index)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  let left = 0;
  let best = null;
  let bestDist = Infinity;

  function considerGap(right) {
    if (right - left < length) return;
    const candidate = clamp(desired, left, right - length);
    const dist = Math.abs(candidate - desired);
    if (dist < bestDist) {
      bestDist = dist;
      best = { startMs: candidate, endMs: candidate + length };
    }
  }

  for (const other of others) {
    if (other.startMs >= limit) break;
    considerGap(Math.min(limit, other.startMs));
    left = Math.max(left, other.endMs);
  }
  considerGap(limit);
  return best;
}

// Resolve the single comparison track shown alongside the active track on the
// timeline (strictly 2 lanes max). Editing any non-original language always
// pairs with the original track; editing the original track pairs with the
// preferred or first available secondary language.
export function pickComparisonTrack(tracks, activeIndex, preferredSecondaryIndex = -1) {
  if (!Array.isArray(tracks) || tracks.length < 2) return null;
  let originalIndex = tracks.findIndex(
    (t) => t && (t.isOriginal || t.id === 'original' || t.id === 'orig') && !t.isAutoTranslate && t.srt
  );
  if (originalIndex < 0) {
    originalIndex = tracks.findIndex((t) => t?.srt && /\(ต้นฉบับ\)/.test(t.label || ''));
  }
  if (originalIndex < 0) {
    originalIndex = tracks.findIndex((t) => Boolean(t?.srt));
  }
  if (originalIndex < 0) return null;

  if (activeIndex !== originalIndex) {
    return tracks[originalIndex]?.srt ? tracks[originalIndex] : null;
  }
  if (
    preferredSecondaryIndex >= 0 &&
    preferredSecondaryIndex !== activeIndex &&
    tracks[preferredSecondaryIndex]?.srt
  ) {
    return tracks[preferredSecondaryIndex];
  }
  return tracks.find((t, i) => i !== activeIndex && Boolean(t?.srt)) || null;
}

// Audio is returned in larger, cache-aligned blocks. Resample just the visible
// interval using non-overlapping partitions so narrow valleys are preserved.
export function visiblePeaks(audio, startMs, endMs, count) {
  const { peaks } = audio;
  const scale = peaks.length / (audio.endMs - audio.startMs);
  const offset = (startMs - audio.startMs) * scale;
  const step = ((endMs - startMs) * scale) / count;
  const result = new Float32Array(count);
  for (let x = 0; x < count; x++) {
    const start = Math.floor(offset + x * step);
    const end = Math.floor(offset + (x + 1) * step);
    const from = Math.max(0, start);
    const to = Math.min(peaks.length, Math.max(from + 1, end));
    for (let i = from; i < to; i++) result[x] = Math.max(result[x], peaks[i]);
  }
  return result;
}

// High-resolution peak + RMS resampling for canvas rendering. Uses non-overlapping
// windows when zoomed out and linear interpolation when zoomed past bin resolution.
export function visibleWaveform(audio, startMs, endMs, count) {
  const { peaks, rms } = audio;
  const outPeaks = new Float32Array(count);
  const outRms = rms?.length ? new Float32Array(count) : null;
  if (!peaks?.length || count <= 0) return { peaks: outPeaks, rms: outRms };
  const scale = peaks.length / (audio.endMs - audio.startMs);
  const offset = (startMs - audio.startMs) * scale;
  const step = ((endMs - startMs) * scale) / count;
  if (step < 1) {
    const last = peaks.length - 1;
    for (let x = 0; x < count; x++) {
      const pos = offset + (x + 0.5) * step - 0.5;
      if (pos < -0.5 || pos > last + 0.5) continue;
      const i0 = Math.max(0, Math.min(last, Math.floor(pos)));
      const i1 = Math.max(0, Math.min(last, i0 + 1));
      const t = Math.max(0, Math.min(1, pos - i0));
      outPeaks[x] = peaks[i0] + (peaks[i1] - peaks[i0]) * t;
      if (outRms) outRms[x] = rms[i0] + (rms[i1] - rms[i0]) * t;
    }
    return { peaks: outPeaks, rms: outRms };
  }
  for (let x = 0; x < count; x++) {
    const from = Math.max(0, Math.floor(offset + x * step));
    const to = Math.min(peaks.length, Math.max(from + 1, Math.floor(offset + (x + 1) * step)));
    let peak = 0;
    let rmsSum = 0;
    let n = 0;
    for (let i = from; i < to; i++) {
      if (peaks[i] > peak) peak = peaks[i];
      if (outRms) {
        rmsSum += rms[i] * rms[i];
        n++;
      }
    }
    outPeaks[x] = peak;
    if (outRms && n) outRms[x] = Math.sqrt(rmsSum / n);
  }
  return { peaks: outPeaks, rms: outRms };
}
