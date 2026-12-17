// Some MSE timelines start slightly after zero. Only nudge a stationary
// playhead into nearby buffered media, never across a missing segment.
export function startupSeekTarget(media, initialTime) {
  const time = media.currentTime;
  if (media.error || media.ended || media.seeking || !Number.isFinite(time) ||
      Math.abs(time - initialTime) > 0.05 || media.played?.length) return null;
  for (let i = 0; i < media.buffered.length; i++) {
    const start = media.buffered.start(i);
    if (start > time + 0.25) break;
    const target = Math.max(start, time) + 0.03;
    if (media.buffered.end(i) >= target + 0.25) return target;
  }
  return null;
}
