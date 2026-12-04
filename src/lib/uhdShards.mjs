/**
 * Sharded Parallel 4K (2160p) HLS Planner & Seamless Playlist Merger
 *
 * Splits long 4K videos across multiple parallel GitHub Actions runners along exact
 * 4-second HLS segment boundaries so full high-sharpness encoding (`-preset fast` SDR
 * and `libx265` True HDR10) always finishes well within the 6-hour runner timeout.
 */

export const DEFAULT_HLS_SEGMENT_SEC = 4;
export const DEFAULT_MAX_UHD_SHARDS = 8;

/**
 * Computes optimal 4-second-aligned shards for 2160p 4K transcoding.
 * - SDR <= 35 min or HDR <= 18 min -> 1 shard (no sharding overhead).
 * - Longer videos -> ceil(duration / targetPerShard), capped at maxShards (default 8).
 *   Target: ~25 min/shard for SDR (~2.2h at 0.17x), ~14 min/shard for Dual-Range HDR (~2.4h).
 */
export function computeUhdShardPlan({
  durationSec,
  isHdr = false,
  maxShards = DEFAULT_MAX_UHD_SHARDS,
  segmentDurationSec = DEFAULT_HLS_SEGMENT_SEC,
} = {}) {
  const duration = Math.max(0, Number(durationSec) || 0);
  const segDur = Math.max(1, Math.round(Number(segmentDurationSec) || DEFAULT_HLS_SEGMENT_SEC));
  const cap = Math.max(1, Math.min(12, Math.floor(Number(maxShards) || DEFAULT_MAX_UHD_SHARDS)));

  const singleThresholdSec = isHdr ? 18 * 60 : 35 * 60;
  const targetPerShardSec = isHdr ? 14 * 60 : 25 * 60;

  if (duration <= 0 || duration <= singleThresholdSec || cap === 1) {
    return {
      shardCount: 1,
      isSharded: false,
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

  const desiredCount = Math.min(cap, Math.max(2, Math.ceil(duration / targetPerShardSec)));
  const rawSpan = duration / desiredCount;
  const align = (sec) => Math.max(segDur, Math.round(sec / segDur) * segDur);

  const boundaries = [0];
  for (let i = 1; i < desiredCount; i++) {
    const candidate = align(rawSpan * i);
    const prev = boundaries[boundaries.length - 1];
    // Ensure each shard has at least 2 full HLS segments and leaves at least 2 segments at the tail
    if (candidate >= prev + segDur * 2 && candidate <= duration - segDur * 2) {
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
    shardCount: actualCount,
    isSharded: actualCount > 1,
    shards,
  };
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
    if (line.startsWith('#EXT-X-MAP:')) {
      const match = line.match(/URI="([^"]+)"/i);
      if (match?.[1]) initFile = match[1].trim();
      continue;
    }
    if (line === '#EXT-X-ENDLIST') {
      hasEndlist = true;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const dur = parseFloat(line.slice(8).split(',')[0]);
      pendingDuration = Number.isFinite(dur) && dur > 0 ? dur : DEFAULT_HLS_SEGMENT_SEC;
      continue;
    }
    if (line.startsWith('#')) continue;

    segments.push({
      duration: Number((pendingDuration ?? DEFAULT_HLS_SEGMENT_SEC).toFixed(6)),
      uri: line,
    });
    pendingDuration = null;
  }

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

/**
 * Stitches all shard manifests (`0 .. shardCount - 1`) into a single RFC 8216 VOD HLS playlist
 * with `#EXT-X-DISCONTINUITY` (and per-shard `#EXT-X-MAP` for fMP4) at shard boundaries so
 * `hls.js` / Safari / ExoPlayer reset MSE timestamps seamlessly with zero A/V drift or stall.
 */
export function mergeHlsShardManifests(manifests = []) {
  if (!Array.isArray(manifests) || manifests.length === 0) {
    throw new Error('Cannot merge empty shard manifest list');
  }

  const sorted = [...manifests].sort((a, b) => Number(a.shardIndex) - Number(b.shardIndex));
  const expectedCount = Number(sorted[0].shardCount) || sorted.length;
  if (sorted.length !== expectedCount) {
    throw new Error(`Incomplete shards: got ${sorted.length} of ${expectedCount}`);
  }

  for (let i = 0; i < expectedCount; i++) {
    if (Number(sorted[i].shardIndex) !== i) {
      throw new Error(`Missing shard index ${i} (found ${sorted[i].shardIndex})`);
    }
    if (!Array.isArray(sorted[i].segments) || sorted[i].segments.length === 0) {
      throw new Error(`Shard ${i} contains no segments`);
    }
  }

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
