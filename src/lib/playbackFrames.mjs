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
