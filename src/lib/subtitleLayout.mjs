// Desktop columns scale with window width. Vertical panes retain their pixel
// sizes so adding a language lane does not shrink the waveform.
export function subtitleSplitBounds(kind, stacked, available) {
  const room = Math.max(0, Math.floor(available));
  if (stacked) {
    if (kind === 'columns') return bounds(136, Math.min(480, room * 0.6), Math.min(300, room * 0.27));
    if (kind === 'timeline') return bounds(30, Math.min(300, room * 0.4), 52);
    return bounds(145, Math.min(420, room * 0.6), 196);
  }
  if (kind === 'columns') {
    return bounds(Math.max(340, room * 28 / 100), Math.min(room - 305, room * 72 / 100), room * 55 / 100);
  }
  // Reserve enough room for the controls, at least one cue and its editor.
  if (kind === 'timeline') return bounds(30, Math.min(440, room - 300), 52);
  return bounds(140, Math.min(520, room - 108), 182);
}

function bounds(minimum, maximum, initial) {
  const min = Math.ceil(minimum);
  const max = Math.max(min, Math.floor(maximum));
  return { min, max, initial: Math.max(min, Math.min(max, Math.round(initial))) };
}

export function resolveSplitSize(limits, preference, width = 0) {
  const px = width ? preference * width : preference;
  if (!Number.isFinite(preference) || preference <= 0 || (width && preference > 1)) return limits.initial;
  return Math.max(limits.min, Math.min(limits.max, Math.round(px)));
}
