/**
 * Adaptive Hover Preview Reel Planner
 * Shared between Next.js client/server, transcode-worker.js, and preview-backfill-worker.js.
 *
 * Cuts REAL moving video highlight clips distributed from 6% -> 92% of the video
 * (skipping black intros / end credits) to form a compact 12-22s preview.mp4.
 */

export const PREVIEW_FILE_NAME = 'preview.mp4';
export const PREVIEW_MAX_LONG_EDGE = 480;
export const PREVIEW_FPS = 24;

/**
 * Computes an adaptive highlight reel plan based on total video duration.
 * - < 30s:        1 continuous highlight clip (up to 10s)
 * - 30s .. 20m:   8 clips x 1.5s = 12.0s
 * - 20m .. 60m:  10 clips x 1.8s = 18.0s
 * - > 60m:       12 clips x 1.8s = 21.6s
 */
export function computePreviewReelPlan(durationSec, { maxClips = null } = {}) {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 1) return null;

  let clipCount;
  let clipDurationSec;

  if (duration < 30) {
    clipCount = 1;
    const start = Number(Math.min(1, duration * 0.1).toFixed(2));
    clipDurationSec = Number(Math.min(10, Math.max(1.5, duration - start - 0.1)).toFixed(2));
    return {
      mode: 'single',
      clipCount: 1,
      clipDurationSec,
      totalDurationSec: clipDurationSec,
      starts: [start],
    };
  }

  if (duration < 20 * 60) {
    clipCount = 8;
    clipDurationSec = 1.5;
  } else if (duration <= 60 * 60) {
    clipCount = 10;
    clipDurationSec = 1.8;
  } else {
    clipCount = 12;
    clipDurationSec = 1.8;
  }

  if (Number.isInteger(maxClips) && maxClips > 0 && maxClips < clipCount) {
    clipCount = maxClips;
  }

  // Spread highlights from 6% to 92% to skip black intros & end credits
  const rangeStart = Math.max(1, duration * 0.06);
  const maxSafeStart = Math.max(rangeStart, duration - clipDurationSec - 0.35);
  const rangeEnd = Math.min(maxSafeStart, Math.max(rangeStart, duration * 0.92 - clipDurationSec));
  const span = Math.max(0, rangeEnd - rangeStart);

  const starts = [];
  for (let i = 0; i < clipCount; i++) {
    const ratio = clipCount > 1 ? i / (clipCount - 1) : 0;
    const t = Number(Math.min(maxSafeStart, rangeStart + span * ratio).toFixed(2));
    if (starts.length === 0 || t > starts[starts.length - 1] + 0.1) {
      starts.push(t);
    }
  }

  const actualCount = starts.length;
  return {
    mode: 'highlights',
    clipCount: actualCount,
    clipDurationSec,
    totalDurationSec: Number((actualCount * clipDurationSec).toFixed(2)),
    starts,
  };
}

/**
 * Computes even H.264-compatible dimensions for preview.mp4 preserving source aspect ratio.
 */
export function computePreviewDimensions(srcWidth, srcHeight, maxLongEdge = PREVIEW_MAX_LONG_EDGE) {
  const w = Number(srcWidth);
  const h = Number(srcHeight);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return { width: 480, height: 270 };
  }
  const even = (val) => Math.max(2, Math.round(val / 2) * 2);
  if (w >= h) {
    const targetW = Math.min(maxLongEdge, even(w));
    const targetH = even((targetW * h) / w);
    return { width: targetW, height: targetH };
  }
  const targetH = Math.min(maxLongEdge, even(h));
  const targetW = even((targetH * w) / h);
  return { width: targetW, height: targetH };
}

/**
 * Maps current playback time inside preview.mp4 back to the active highlight segment
 * and approximate timestamp in the original video.
 */
export function getPreviewSegmentState(currentTimeSec, reelDurationSec, plan) {
  if (!plan || !plan.clipCount) {
    const safeDur = Number(reelDurationSec) > 0 ? Number(reelDurationSec) : 1;
    return {
      segmentIndex: 0,
      segmentCount: 1,
      segmentProgress: Math.min(1, Math.max(0, (Number(currentTimeSec) || 0) / safeDur)),
      sourceTimeSec: null,
    };
  }

  const totalDur = Number(reelDurationSec) > 0 ? Number(reelDurationSec) : plan.totalDurationSec;
  const clampedTime = Math.min(Math.max(0, Number(currentTimeSec) || 0), totalDur);
  const perClip = totalDur / plan.clipCount;
  const rawIdx = perClip > 0 ? Math.floor(clampedTime / perClip) : 0;
  const segmentIndex = Math.min(plan.clipCount - 1, Math.max(0, rawIdx));
  const offsetInClip = Math.max(0, clampedTime - segmentIndex * perClip);
  const segmentProgress = perClip > 0 ? Math.min(1, offsetInClip / perClip) : 0;
  const baseStart = plan.starts[segmentIndex] ?? 0;

  return {
    segmentIndex,
    segmentCount: plan.clipCount,
    segmentProgress,
    sourceTimeSec: Math.round(baseStart + offsetInClip),
  };
}

/**
 * Maps current playback time inside a multi-segment highlight reel (with exact per-segment durations)
 * to the active segment index and smooth 0..1 progress within that segment.
 */
export function getSegmentProgressFromDurations(currentTimeSec, segmentDurations = []) {
  const durations = Array.isArray(segmentDurations)
    ? segmentDurations.map((d) => Number(d)).filter((d) => Number.isFinite(d) && d > 0)
    : [];
  if (durations.length === 0) {
    return { segmentIndex: 0, segmentCount: 1, segmentProgress: 0 };
  }

  const total = durations.reduce((sum, d) => sum + d, 0);
  if (total <= 0) {
    return { segmentIndex: 0, segmentCount: durations.length, segmentProgress: 0 };
  }

  const rawTime = Math.max(0, Number(currentTimeSec) || 0);
  const t = rawTime >= total ? total : rawTime;
  let elapsed = 0;

  for (let i = 0; i < durations.length; i++) {
    const dur = durations[i];
    if (t < elapsed + dur || i === durations.length - 1) {
      const offset = Math.max(0, t - elapsed);
      return {
        segmentIndex: i,
        segmentCount: durations.length,
        segmentProgress: Math.min(1, Math.max(0, offset / dur)),
      };
    }
    elapsed += dur;
  }

  return { segmentIndex: durations.length - 1, segmentCount: durations.length, segmentProgress: 1 };
}

const PREVIEW_PLAYLIST_PRIORITY = ['360p.m3u8', '480p.m3u8', '144p.m3u8', '720p.m3u8', '1080p.m3u8'];

function pickBestPlaylistName(names = []) {
  if (!Array.isArray(names) || names.length === 0) return null;
  const sdr = names.filter((raw) => {
    const name = String(raw || '').toLowerCase();
    if (!name.endsWith('.m3u8') || name === 'master.m3u8') return false;
    if (name.includes('atmos') || name.includes('audio') || name.includes('hdr') || name.includes('dv')) return false;
    return true;
  });
  const pool = sdr.length > 0
    ? sdr
    : names.filter((raw) => {
        const name = String(raw || '').toLowerCase();
        return name.endsWith('.m3u8') && name !== 'master.m3u8' && !name.includes('atmos') && !name.includes('audio');
      });
  if (!pool.length) return null;

  for (const preferred of PREVIEW_PLAYLIST_PRIORITY) {
    const exact = pool.find((n) => String(n).toLowerCase() === preferred);
    if (exact) return exact;
  }
  return pool[0];
}

/**
 * Selects the best low-bandwidth SDR HLS sub-playlist from a OneDrive source items array
 * for smooth highlight preview playback (prefers 360p -> 480p -> 144p -> 720p).
 */
export function selectPreviewHlsPlaylistItem(items = []) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const eligible = items.filter((item) => item?.name && (item.content || item.downloadUrl));
  const bestName = pickBestPlaylistName(eligible.map((item) => item.name));
  if (!bestName) return null;
  return eligible.find((item) => item.name === bestName) || null;
}

/**
 * Selects the best low-bandwidth HLS sub-playlist entry from a `{ [fileName]: m3u8Text }` map
 * (such as decompressed `m3u8_cache_br` in Neon DB).
 */
export function selectPreviewHlsPlaylistFromMap(m3u8Map = {}) {
  if (!m3u8Map || typeof m3u8Map !== 'object') return null;
  const validEntries = Object.entries(m3u8Map).filter(
    ([name, content]) => name && typeof content === 'string' && content.includes('#EXTM3U')
  );
  if (!validEntries.length) return null;
  const bestName = pickBestPlaylistName(validEntries.map(([name]) => name));
  if (!bestName) return null;
  return { name: bestName, content: m3u8Map[bestName] };
}

function normalizeRelativeHlsFile(rawUri) {
  const trimmed = String(rawUri || '').trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed.replace(/^\.?\//, '');
}

/**
 * Parses an HLS media playlist and chooses 6-8 evenly distributed highlight segments across 6% -> 92%
 * along with the minimal list of required files (`init_*.mp4` + picked segments) for single-batch fetching.
 */
export function parseHlsHighlightPlan(m3u8Text, { targetClips = null } = {}) {
  const lines = String(m3u8Text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let initUri = null;
  let version = 3;
  let maxSegDur = 4;
  const segments = [];
  let pendingDur = 0;
  let timeline = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-VERSION:')) {
      const parsed = parseInt(line.slice(15), 10);
      if (Number.isFinite(parsed) && parsed > 0) version = parsed;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const match = line.match(/URI="([^"]+)"/i);
      if (match) initUri = match[1];
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const dur = parseFloat(line.slice(8).split(',')[0]);
      pendingDur = Number.isFinite(dur) && dur > 0 ? dur : 4;
      continue;
    }
    if (line.startsWith('#')) continue;

    const dur = pendingDur > 0 ? pendingDur : 4;
    if (dur > maxSegDur) maxSegDur = dur;
    segments.push({
      uri: line,
      duration: dur,
      start: timeline,
    });
    timeline += dur;
    pendingDur = 0;
  }

  if (segments.length === 0 || timeline <= 0) return null;

  // Choose 6-8 distinct segments across 6% -> 92% (or all segments if short video <= 6 segments)
  let picked = [];
  if (segments.length <= 6) {
    picked = segments.map((seg, index) => ({ ...seg, index }));
  } else {
    const desiredCount =
      Number.isInteger(targetClips) && targetClips > 0
        ? targetClips
        : timeline > 2400
          ? 8
          : 6;
    const rangeStart = timeline * 0.06;
    const rangeEnd = Math.max(rangeStart, timeline * 0.92);
    const span = Math.max(0, rangeEnd - rangeStart);
    const usedIndexes = new Set();

    for (let i = 0; i < desiredCount; i++) {
      const ratio = desiredCount > 1 ? i / (desiredCount - 1) : 0;
      const targetSec = rangeStart + span * ratio;
      let segIdx = segments.findIndex(
        (seg) => targetSec >= seg.start && targetSec < seg.start + seg.duration
      );
      if (segIdx < 0) segIdx = segments.length - 1;
      if (!usedIndexes.has(segIdx)) {
        usedIndexes.add(segIdx);
        picked.push({ ...segments[segIdx], index: segIdx });
      }
    }
  }

  const requiredFiles = [];
  const seen = new Set();
  if (initUri) {
    const cleanInit = normalizeRelativeHlsFile(initUri);
    if (cleanInit && !/^https?:\/\//i.test(cleanInit) && !seen.has(cleanInit)) {
      seen.add(cleanInit);
      requiredFiles.push(cleanInit);
    }
  }
  for (const seg of picked) {
    const cleanSeg = normalizeRelativeHlsFile(seg.uri);
    if (cleanSeg && !/^https?:\/\//i.test(cleanSeg) && !seen.has(cleanSeg)) {
      seen.add(cleanSeg);
      requiredFiles.push(cleanSeg);
    }
  }

  return {
    initUri,
    version,
    maxSegDur,
    picked,
    requiredFiles,
    totalVideoDurationSec: Number(timeline.toFixed(2)),
  };
}

/**
 * Builds a single continuous VOD HLS media playlist containing 6-8 evenly sampled
 * segments across 6% -> 92% of the video separated by `#EXT-X-DISCONTINUITY`.
 *
 * Because hls.js pre-buffers upcoming discontinuity segments ahead of playback into MSE,
 * scene transitions play frame-accurately at full FPS with ZERO manual seeking and ZERO stutter.
 */
export function buildHlsHighlightPlaylist(
  m3u8Text,
  resolveUri,
  { targetClips = null } = {}
) {
  const plan = parseHlsHighlightPlan(m3u8Text, { targetClips });
  if (!plan) return null;

  const { initUri, version, maxSegDur, picked } = plan;
  const resolvedInit = initUri ? resolveUri(initUri) : null;
  if (initUri && !resolvedInit) return null;

  const resolvedPicked = [];
  for (const seg of picked) {
    const resolvedSeg = resolveUri(seg.uri);
    if (resolvedSeg) {
      resolvedPicked.push({ ...seg, resolvedUri: resolvedSeg });
    }
  }
  if (resolvedPicked.length === 0) return null;

  const effectiveVersion = resolvedInit ? Math.max(version, 7) : Math.max(version, 3);
  const out = [
    '#EXTM3U',
    `#EXT-X-VERSION:${effectiveVersion}`,
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxSegDur))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  for (let i = 0; i < resolvedPicked.length; i++) {
    const seg = resolvedPicked[i];
    const prev = i > 0 ? resolvedPicked[i - 1] : null;
    const isNonContiguous = prev != null && (seg.index == null || prev.index == null || seg.index !== prev.index + 1);

    if (isNonContiguous) {
      out.push('#EXT-X-DISCONTINUITY');
    }
    if (resolvedInit && (i === 0 || isNonContiguous)) {
      out.push(`#EXT-X-MAP:URI="${resolvedInit}"`);
    }
    out.push(`#EXTINF:${seg.duration.toFixed(3)},`);
    out.push(seg.resolvedUri);
  }

  out.push('#EXT-X-ENDLIST');
  return {
    playlistText: out.join('\n'),
    segmentCount: resolvedPicked.length,
    segmentDurations: resolvedPicked.map((s) => Number(s.duration.toFixed(3))),
    totalDurationSec: Number(
      resolvedPicked.reduce((sum, s) => sum + s.duration, 0).toFixed(2)
    ),
  };
}
