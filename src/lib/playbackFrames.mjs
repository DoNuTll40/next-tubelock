// Read the browser's counters passively. Requesting a callback for every
// frame can keep Chrome rendering an offscreen video and create drops.
export function samplePlaybackFrames(video, previous = null, now = performance.now()) {
  const quality = video.getVideoPlaybackQuality?.();
  const total = quality?.totalVideoFrames ?? video.webkitDecodedFrameCount ?? null;
  const dropped = quality?.droppedVideoFrames ?? video.webkitDroppedFrameCount ?? null;
  const sample = { total, dropped, time: now, fps: null };
  if (video.paused || video.seeking || !Number.isFinite(total) || !Number.isFinite(dropped)) {
    sample.time = null;
    return sample;
  }

  if (previous?.time != null && now > previous.time) {
    const frames = total - previous.total;
    const missed = dropped - previous.dropped;
    // A new media resource can reset either counter between two samples.
    if (missed >= 0 && frames >= missed) {
      sample.fps = (frames - missed) * 1000 / (now - previous.time);
    }
  }
  return sample;
}

// Correlations over one visible playback interval, not CPU/GPU attribution.
export function diagnosePlayback(previous, frames, context, transition = null) {
  if (frames.fps == null || previous?.time == null) return null;
  const dropped = frames.dropped - previous.dropped;
  const total = frames.total - previous.total;
  const elapsedMs = Math.round(frames.time - previous.time);
  const { waiting, buffer, kbps, bitrate, longTaskMs, switched, rate } = context;
  const ambientFade = Boolean(context.ambient && transition &&
    transition.start < frames.time && transition.end > previous.time);
  const signals = [];
  if (waiting || buffer < 0.5 * rate) {
    signals.push(buffer < 0.5 * rate ? 'บัฟเฟอร์ต่ำ' : 'รอข้อมูล');
    if (kbps > 0 && bitrate > 0 && kbps < bitrate * rate) signals.push('ความเร็วโหลดต่ำกว่าบิตเรต');
  }
  if (switched) signals.push('เปลี่ยนคุณภาพ');
  if (dropped && context.fullscreenChange) signals.push(context.fullscreenChange === 'enter' ? 'เข้าเต็มจอ' : 'ออกจากเต็มจอ');
  if (dropped && context.rotated) signals.push('หมุนจอ');
  if (longTaskMs >= 50) signals.push(`งานหน้าเว็บ ${Math.round(longTaskMs)}ms`);
  if (elapsedMs > 1250) signals.push(`จับเวลาช้า ${elapsedMs - 1000}ms`);
  if (rate > 1) signals.push(`เล่น ${rate}×`);
  if (dropped && ambientFade) signals.push('ตรงช่วงเปลี่ยนแสง Ambient');
  if (!signals.length && dropped) {
    signals.push(buffer >= 2 * rate ? 'บัฟเฟอร์พอ · ยังไม่ทราบสาเหตุ' : 'ยังระบุสาเหตุไม่ได้');
  }
  return {
    ...context, ambientFade, elapsedMs, dropped, total, fps: Number(frames.fps.toFixed(1)),
    percent: total ? Number((100 * dropped / total).toFixed(1)) : null,
    signal: signals.join(' · '),
  };
}

// Include clean intervals as well as drops. Keep resolution and codec separate
// so a quality switch cannot masquerade as an improvement from toggling Ambient.
export function summarizePlaybackWindows(windows) {
  const groups = new Map();
  for (const sample of windows) {
    if (!sample.total || sample.switched || sample.waiting || sample.rate !== 1 || sample.buffer < 2) continue;
    const phase = !sample.ambient ? 'off' : sample.ambientFade ? 'fade' : 'on';
    const display = [sample.fullscreenChange, sample.rotated && 'rotate'].filter(Boolean).join('+');
    const key = `${sample.height}p ${sample.codec} Ambient=${phase}${display ? ' ' + display : ''}`;
    const group = groups.get(key) || { dropped: 0, total: 0 };
    group.dropped += sample.dropped;
    group.total += sample.total;
    groups.set(key, group);
  }
  return Array.from(groups, ([key, { dropped, total }]) =>
    `${key}: ${dropped}/${total} (${(100 * dropped / total).toFixed(2)}%)`);
}
