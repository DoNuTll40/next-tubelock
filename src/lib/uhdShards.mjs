/**
 * Split 720p, 1080p, 1440p and 2160p encodes across GitHub Actions runners
 * on 4-second HLS segment boundaries, then merge their playlists.
 */

export const DEFAULT_HLS_SEGMENT_SEC = 4;
export const DEFAULT_MAX_FHD_SHARDS = 3;
export const DEFAULT_MAX_QHD_SHARDS = 6;
export const DEFAULT_MAX_UHD_SHARDS = 8;

const LANE_SHARD_PROFILES = {
  fast_sd: { defaultMaxShards: 96 },
  hd: { defaultMaxShards: 2 },
  fhd: {
    defaultMaxShards: DEFAULT_MAX_FHD_SHARDS,
    sdr: { singleThresholdSec: 60 * 60, targetPerShardSec: 45 * 60 },
    sdrHighFps: { singleThresholdSec: 45 * 60, targetPerShardSec: 35 * 60 },
    hdr: { singleThresholdSec: 30 * 60, targetPerShardSec: 25 * 60 },
    hdrHighFps: { singleThresholdSec: 24 * 60, targetPerShardSec: 20 * 60 },
  },
  qhd: {
    defaultMaxShards: DEFAULT_MAX_QHD_SHARDS,
    sdr: { singleThresholdSec: 50 * 60, targetPerShardSec: 35 * 60 },
    sdrHighFps: { singleThresholdSec: 38 * 60, targetPerShardSec: 28 * 60 },
    hdr: { singleThresholdSec: 25 * 60, targetPerShardSec: 18 * 60 },
    hdrHighFps: { singleThresholdSec: 20 * 60, targetPerShardSec: 15 * 60 },
  },
  uhd: {
    defaultMaxShards: DEFAULT_MAX_UHD_SHARDS,
    sdr: { singleThresholdSec: 35 * 60, targetPerShardSec: 25 * 60 },
    sdrHighFps: { singleThresholdSec: 25 * 60, targetPerShardSec: 18 * 60 },
    hdr: { singleThresholdSec: 18 * 60, targetPerShardSec: 14 * 60 },
    hdrHighFps: { singleThresholdSec: 14 * 60, targetPerShardSec: 11 * 60 },
  },
};

const ONLY_LANE_ALIASES = {
  fast_sd: 'fast_sd',
  sd: 'fast_sd',
  preview: 'preview',
  standard: 'standard',
  sd_extras: 'sd_extras',
  hd: 'hd',
  '720p': 'hd',
  fhd: 'fhd',
  '1080p': 'fhd',
  qhd: 'qhd',
  '2k': 'qhd',
  '1440p': 'qhd',
  uhd: 'uhd',
  '4k': 'uhd',
  '2160p': 'uhd',
};

/**
 * Parses comma/plus/space-separated `only_lane` strings (e.g. "uhd", "qhd,uhd", "2k, 4k")
 * into canonical lane names. Empty input returns an empty array (meaning all lanes).
 */
export function parseOnlyLanes(rawInput) {
  const cleaned = String(rawInput || '').trim().toLowerCase();
  if (!cleaned) return [];
  const tokens = cleaned.split(/[,+\s]+/).map((t) => t.trim()).filter(Boolean);
  const resolved = [];
  for (const token of tokens) {
    const canonical = ONLY_LANE_ALIASES[token];
    if (canonical && !resolved.includes(canonical)) {
      resolved.push(canonical);
    }
  }
  return resolved;
}

/**
 * Computes 4-second-aligned shards for `hd`, `fhd`, `qhd` or `uhd` transcoding.
 * Adjusts shard targets automatically for Dual-Range HDR and high-framerate (>= 48 fps) sources.
 */
export function computeLaneShardPlan({
  lane = 'uhd',
  durationSec,
  isHdr = false,
  fps = 30,
  maxShards,
  guardJobDuration = false,
  queueSlices = false,
  runnerSlots = 0,
  measuredSpeed = 0,
  sourceEdge = 0,
  segmentDurationSec = DEFAULT_HLS_SEGMENT_SEC,
} = {}) {
  const requestedLane = String(lane).trim().toLowerCase();
  const normalizedLane = Object.hasOwn(LANE_SHARD_PROFILES, requestedLane) ? requestedLane : 'uhd';
  const profile = LANE_SHARD_PROFILES[normalizedLane];
  const duration = Math.max(0, Number(durationSec) || 0);
  const segDur = Math.max(1, Math.round(Number(segmentDurationSec) || DEFAULT_HLS_SEGMENT_SEC));
  const limit = normalizedLane === 'hd' ? 2 : normalizedLane === 'fhd' ? DEFAULT_MAX_FHD_SHARDS : 12;
  const cap = Math.max(1, Math.min(limit, Math.floor(Number(maxShards) || profile.defaultMaxShards)));
  const isHighFps = Number(fps) >= 48;
  // 22 minutes of work at the observed source seconds / wall second.
  // Limit calibration to plausible spans and retain the long-job guard.
  const learned = measuredSpeed > 0 ? Math.min(5400, Math.max(120, measuredSpeed * 1320)) : 0;
  if (normalizedLane === 'fast_sd') {
    // Each SD sheet covers 100 * 5s, four HD sheets and 125 HLS segments.
    const initial = sourceEdge >= 3840 ? 1000 : sourceEdge >= 2560 ? 1500 : 2500;
    const seconds = learned || initial / (isHighFps ? 2 : 1) / (isHdr ? 2 : 1);
    const baseSpan = Math.max(500, Math.round(seconds / 500) * 500, Math.ceil(duration / 96 / 500) * 500);
    // Retain the time guard and prefer whole sheets when the load is balanced.
    // A partial sheet belongs to the runner covering its first timestamp.
    const span = runnerSlots > 0
      ? Math.min(baseSpan * 6, Math.ceil(duration / runnerSlots / 500) * 500 || 500)
      : baseSpan;
    // Fold a tiny final slice into its predecessor, keeping all cuts aligned.
    const sheetCount = Math.max(1, Math.ceil((duration - Math.min(120, span / 5)) / span));
    const rebalance = runnerSlots > 1 && (sheetCount < runnerSlots ||
      (sheetCount === runnerSlots && duration - span * (sheetCount - 1) < span * 0.75));
    const count = rebalance ? availableSlices(duration, runnerSlots, segDur) : sheetCount;
    const boundary = i => rebalance ? alignedCut(duration, i, count, segDur) : i * span;
    const shards = Array.from({ length: count }, (_, index) => {
      const startSec = boundary(index);
      const endSec = index + 1 === count ? null : boundary(index + 1);
      return { index, count, startSec, endSec, durationSec: (endSec ?? duration) - startSec,
        label: `${index + 1}/${count}` };
    });
    return { lane: normalizedLane, shardCount: count, isSharded: count > 1, isHighFps, shards };
  }

  const timing = normalizedLane === 'hd'
    ? { singleThresholdSec: 0, targetPerShardSec: Math.max(1, duration / 2) }
    : isHdr
    ? (isHighFps ? profile.hdrHighFps : profile.hdr)
    : (isHighFps ? profile.sdrHighFps : profile.sdr);
  const { singleThresholdSec, targetPerShardSec } = timing;

  // Leave frequent hand-off points for new uploads. Preserve stream copy
  // (one job), unknown durations and the existing minimum segment lengths.
  const sliceMinutes = { hd: 30, fhd: 18, qhd: 12, uhd: 8 }[normalizedLane];
  const span = learned || sliceMinutes * 60 * (isHighFps ? 0.75 : 1) * (isHdr ? 0.5 : 1);
  const queued = queueSlices ? Math.min(96, Math.ceil(duration / span)) : 1;
  if (duration <= 0 || (!runnerSlots && duration <= singleThresholdSec && queued <= 1) || cap === 1) {
    return {
      lane: normalizedLane,
      shardCount: 1,
      isSharded: false,
      isHighFps,
      shards: [
        {
          index: 0,
          count: 1,
          label: '1/1',
          startSec: 0,
          endSec: null,
          durationSec: Math.round(duration),
        },
      ],
    };
  }

  // Budget ~4.5h of processing plus 1.5h for setup, I/O and retries.
  // Conservative source-minute budgets, not a runtime guarantee. HDR runs
  // two passes. More jobs run in waves under the workflow concurrency cap.
  const minutes = { hd: 180, fhd: 120, qhd: 60, uhd: 36 }[normalizedLane];
  const safeSpan = minutes * 60 * (isHighFps ? 0.75 : 1) * (isHdr ? 0.5 : 1);
  const guardCount = guardJobDuration ? Math.min(64, Math.ceil(duration / safeSpan)) : 1;
  // Uploads and repairs can use one balanced slice per runner unless the time guard
  // requires additional waves. Only legacy queue callers use duration targets.
  const desiredCount = runnerSlots > 0 ? availableSlices(duration, Math.max(guardCount, runnerSlots), segDur) :
    Math.max(queued, guardCount, queueSlices && learned ? 2 :
      Math.min(cap, Math.max(2, Math.ceil(duration / targetPerShardSec))));
  const boundaries = [0];
  for (let i = 1; i < desiredCount; i++) {
    const candidate = runnerSlots > 0
      ? alignedCut(duration, i, desiredCount, segDur)
      : Math.round(duration / desiredCount * i / segDur) * segDur;
    const prev = boundaries[boundaries.length - 1];
    // Explicit budgets already reserve at least one HLS segment per runner.
    if (runnerSlots > 0 || (candidate >= prev + segDur * 2 && candidate <= duration - segDur * 2)) {
      boundaries.push(candidate);
    }
  }

  const actualCount = boundaries.length;
  const shards = boundaries.map((startSec, index) => {
    const endSec = index < actualCount - 1 ? boundaries[index + 1] : null;
    const shardDuration = endSec != null ? endSec - startSec : Math.max(0, Math.round(duration - startSec));
    return {
      index,
      count: actualCount,
      label: `${index + 1}/${actualCount}`,
      startSec,
      endSec,
      durationSec: shardDuration,
    };
  });

  return {
    lane: normalizedLane,
    shardCount: actualCount,
    isSharded: actualCount > 1,
    isHighFps,
    shards,
  };
}

function availableSlices(duration, requested, segment) {
  return Math.max(1, Math.min(Math.floor(duration / segment), Math.floor(requested)));
}

function alignedCut(duration, index, count, segment) {
  // Distribute whole segments, leaving the fractional tail on the last runner.
  return Math.round(Math.floor(duration / segment) * index / count) * segment;
}

/**
 * Computes optimal 4-second-aligned shards for 2160p 4K transcoding.
 */
export function computeUhdShardPlan(options = {}) {
  return computeLaneShardPlan({ ...options, lane: 'uhd' });
}

/**
 * Computes optimal 4-second-aligned shards for 1440p 2K QHD transcoding.
 */
export function computeQhdShardPlan(options = {}) {
  return computeLaneShardPlan({ ...options, lane: 'qhd' });
}

export function computeFhdShardPlan(options = {}) {
  return computeLaneShardPlan({ ...options, lane: 'fhd' });
}

// MP4 fragments otherwise restart tfdt at zero in each independent encode.
// An output offset alone is absorbed by the muxer's edit list.
export function shardFmp4Args(startSec) {
  return ['-avoid_negative_ts', 'disabled', '-output_ts_offset', String(startSec),
    '-hls_segment_options', 'movflags=+negative_cts_offsets+frag_discont'];
}

export function getShardSegmentPrefix(qualityName, shardIndex) {
  return `stream_${qualityName}_s${shardIndex}_`;
}

export function getShardInitFileName(qualityName, shardIndex) {
  return `init_${qualityName}_s${shardIndex}.mp4`;
}

/**
 * Uses `.json` (NOT `.m3u8`) for intermediate shard manifests so live HLS playlist
 * scanners (`isMasterPlaylistConsistent`, `hydrateM3u8Contents`) never pick up shard partials.
 */
export function getShardManifestFileName(qualityName, shardIndex) {
  return `shard_${qualityName}_s${shardIndex}.json`;
}

/**
 * Parses an FFmpeg-generated shard `.m3u8` into a compact JSON manifest for deterministic merging.
 */
export function parseHlsShardManifest(
  m3u8Text,
  { shardIndex, shardCount, qualityName, isFmp4 = false } = {}
) {
  const lines = String(m3u8Text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines[0] !== '#EXTM3U') throw Error('Invalid HLS header');
  let version = isFmp4 ? 7 : 3;
  let targetDuration = DEFAULT_HLS_SEGMENT_SEC;
  let initFile = null;
  let hasEndlist = false;
  let pendingDuration = null;
  const segments = [];

  for (const line of lines) {
    if (line.startsWith('#EXT-X-VERSION:')) {
      const parsed = parseInt(line.slice(15), 10);
      if (Number.isFinite(parsed) && parsed > 0) version = parsed;
      continue;
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const parsed = parseInt(line.slice(22), 10);
      if (Number.isFinite(parsed) && parsed > 0) targetDuration = parsed;
      continue;
    }
    if (hasEndlist) throw Error('Data after HLS end marker');
    if (line.startsWith('#EXT-X-MAP:')) {
      if (initFile || segments.length) throw Error('Unexpected init map in shard');
      const match = line.match(/URI="([^"]+)"/i);
      if (!match?.[1]?.trim()) throw Error('Invalid init map');
      initFile = match[1].trim();
      continue;
    }
    if (line === '#EXT-X-ENDLIST') {
      hasEndlist = true;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const dur = Number(line.slice(8).split(',')[0]);
      if (pendingDuration != null || !Number.isFinite(dur) || dur <= 0) throw Error('Invalid HLS segment duration');
      pendingDuration = dur;
      continue;
    }
    if (line.startsWith('#')) continue;

    if (pendingDuration == null) throw Error('Missing HLS segment duration');
    segments.push({
      duration: pendingDuration,
      uri: line,
    });
    pendingDuration = null;
  }

  if (pendingDuration != null) throw Error('Missing HLS segment URI');
  if (!hasEndlist) {
    throw new Error(`Shard ${shardIndex} playlist for ${qualityName} is missing #EXT-X-ENDLIST`);
  }
  if (segments.length === 0) {
    throw new Error(`Shard ${shardIndex} playlist for ${qualityName} has 0 segments`);
  }
  if (isFmp4 && !initFile) {
    throw new Error(`Shard ${shardIndex} fMP4 playlist for ${qualityName} is missing #EXT-X-MAP`);
  }

  return {
    shardIndex: Number(shardIndex),
    shardCount: Number(shardCount),
    qualityName: String(qualityName),
    isFmp4: Boolean(isFmp4 || initFile),
    version,
    targetDuration,
    initFile,
    segments,
    totalDurationSec: Number(segments.reduce((sum, s) => sum + s.duration, 0).toFixed(3)),
  };
}

// Legacy HQ manifests lack identity and bounds. Accept whole legacy sets only.
// A new worker always writes both, including an explicit null for the base version.
function validateShards(sorted, job) {
  const first = sorted[0];
  const seen = new Set();
  const duration = first.videoMeta?.duration;
  const timed = sorted.some(s => s.startSec !== undefined || s.endSec !== undefined || s.seconds !== undefined);
  const identified = sorted.some(s => s.videoId !== undefined || s.versionId !== undefined);
  const close = (a, b) => Math.abs(a - b) <= 0.001;
  let next = 0;
  let actual = 0;
  if (job && (!(duration > 0) || !Number.isFinite(duration))) throw Error('Invalid source duration');
  if ((first.schema === 2 || identified) && !timed) throw Error('Missing shard timeline');
  for (const [index, s] of sorted.entries()) {
    if (s.shardIndex !== index || s.shardCount !== sorted.length) throw Error('Missing or duplicate shard index/count');
    if (s.schema !== first.schema || (s.schema !== undefined && s.schema !== 2) ||
        s.qualityName !== first.qualityName || s.runId !== first.runId ||
        s.videoMeta?.duration !== duration || s.isFmp4 !== first.isFmp4) throw Error('Inconsistent shard metadata');
    if (identified || s.schema === 2) {
      if (!Number.isSafeInteger(s.videoId) || s.videoId <= 0 ||
          !(s.versionId === null || (Number.isSafeInteger(s.versionId) && s.versionId > 0)) ||
          s.videoId !== first.videoId || s.versionId !== first.versionId ||
          (job && (s.videoId !== job.videoId || s.versionId !== job.versionId))) throw Error('Mismatched shard video/version');
    }
    if (job) {
      const q = s.qualityMeta;
      if (s.runId !== job.runId || s.qualityName !== job.qualityName || q?.name !== s.qualityName ||
          q.tier + 'p' + (q.is_hdr ? '_hdr' : '') !== q.name || Boolean(q.is_fmp4) !== s.isFmp4 ||
          ['width','height','audio_channels','audio_layout','hdr_type','hdr_codec'].some(k => q[k] !== first.qualityMeta[k])) {
        throw Error('Mismatched shard rendition');
      }
    }
    if (!Array.isArray(s.segments) || !s.segments.length) throw Error('Empty shard');
    if (s.isFmp4 ? !s.initFile || (job && s.initFile !== getShardInitFileName(s.qualityName, index)) : s.initFile) {
      throw Error('Invalid shard init file');
    }
    let sum = 0;
    for (const [n, seg] of s.segments.entries()) {
      if (!Number.isFinite(seg?.duration) || seg.duration <= 0) throw Error('Invalid segment duration');
      if (typeof seg.uri !== 'string' || !seg.uri.trim() || seen.has(seg.uri)) throw Error('Invalid or duplicate segment URI');
      seen.add(seg.uri);
      if (job && seg.uri !== getShardSegmentPrefix(s.qualityName, index) +
          String(n).padStart(3, '0') + (s.isFmp4 ? '.m4s' : '.ts')) throw Error('Unexpected segment sequence');
      sum += seg.duration;
    }
    if ((job || s.totalDurationSec !== undefined) && !close(sum, s.totalDurationSec)) throw Error('Shard duration checksum mismatch');
    actual += sum;
    if (timed) {
      const end = s.startSec + s.seconds;
      if (!Number.isFinite(s.startSec) || !Number.isFinite(s.seconds) || s.seconds <= 0 ||
          !close(s.startSec, next) || (job && s.startSec % DEFAULT_HLS_SEGMENT_SEC) ||
          ((s.schema === 2 || s.endSec != null) && (!Number.isFinite(s.endSec) || !close(end, s.endSec))) ||
          Math.abs(sum - s.seconds) > 2.001) throw Error('Invalid shard timeline at ' + index);
      next = end;
    }
  }
  // Source duration is rounded to seconds. Allow the existing two seconds of
  // muxing tolerance plus one frame per extra join for fractional frame rates.
  if (duration != null && ((timed && !close(next, duration)) ||
      Math.abs(actual - duration) > 2.001 + (sorted.length - 1) / Math.max(1, Number(first.videoMeta.fps) || 24))) {
    throw Error('Incomplete HLS coverage');
  }
}

/**
 * Stitches all shard manifests (`0 .. shardCount - 1`) into a single RFC 8216 VOD HLS playlist
 * with `#EXT-X-DISCONTINUITY` (and per-shard `#EXT-X-MAP` for fMP4) at shard boundaries so
 * `hls.js` / Safari / ExoPlayer reset MSE timestamps seamlessly with zero A/V drift or stall.
 */
export function mergeHlsShardManifests(manifests = [], job) {
  if (!Array.isArray(manifests) || manifests.length === 0) {
    throw new Error('Cannot merge empty shard manifest list');
  }

  const sorted = [...manifests].sort((a, b) => Number(a.shardIndex) - Number(b.shardIndex));
  const expectedCount = Number(sorted[0].shardCount) || sorted.length;
  if (sorted.length !== expectedCount) {
    throw new Error(`Incomplete shards: got ${sorted.length} of ${expectedCount}`);
  }

  validateShards(sorted, job);

  const isFmp4 = sorted.some((m) => m.isFmp4 || m.initFile);
  let maxVersion = isFmp4 ? 7 : 3;
  let maxSegDur = DEFAULT_HLS_SEGMENT_SEC;
  let totalSegments = 0;
  let totalDurationSec = 0;

  for (const shard of sorted) {
    if (Number(shard.version) > maxVersion) maxVersion = Number(shard.version);
    if (Number(shard.targetDuration) > maxSegDur) maxSegDur = Number(shard.targetDuration);
    for (const seg of shard.segments) {
      if (Number(seg.duration) > maxSegDur) maxSegDur = Number(seg.duration);
    }
  }

  const out = [
    '#EXTM3U',
    `#EXT-X-VERSION:${maxVersion}`,
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxSegDur))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  for (let i = 0; i < sorted.length; i++) {
    const shard = sorted[i];
    if (i > 0) {
      out.push('#EXT-X-DISCONTINUITY');
    }
    if (isFmp4) {
      if (!shard.initFile) {
        throw new Error(`Shard ${i} is missing fMP4 init segment`);
      }
      out.push(`#EXT-X-MAP:URI="${shard.initFile}"`);
    }
    for (const seg of shard.segments) {
      const dur = Number(seg.duration);
      out.push(`#EXTINF:${dur.toFixed(6)},`);
      out.push(seg.uri);
      totalSegments += 1;
      totalDurationSec += dur;
    }
  }

  out.push('#EXT-X-ENDLIST');
  return {
    playlistText: out.join('\n') + '\n',
    totalSegments,
    totalDurationSec: Number(totalDurationSec.toFixed(3)),
    shardCount: expectedCount,
    isFmp4,
  };
}
