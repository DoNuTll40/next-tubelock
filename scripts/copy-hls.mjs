import fs from 'node:fs';
import path from 'node:path';
import { getRenditionDimensions, supportsRendition } from '../src/lib/transcodeResolution.mjs';

const thresholds = { 720: 5, 1080: 10, 1440: 15, 2160: 25 };

export function copyTier(video, bps) {
  if (video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' ||
      !['Constrained Baseline', 'Baseline', 'Main', 'High'].includes(video.profile) ||
      !['progressive', 'unknown', undefined].includes(video.field_order) ||
      !['1:1', 'N/A', undefined].includes(video.sample_aspect_ratio)) return null;
  const { width, height } = video;
  for (const tier of [2160, 1440, 1080, 720]) {
    if (!supportsRendition(width, height, tier)) continue;
    const target = getRenditionDimensions(width, height, tier);
    return width === target.width && height === target.height &&
      bps >= thresholds[tier] * 1_000_000 ? tier : null;
  }
  return null;
}

export function copyHlsArgs(input, audioArgs, prefix, playlist) {
  return ['-y', '-xerror', '-i', input, '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy', ...audioArgs, '-f', 'hls', '-hls_time', '4',
    '-hls_playlist_type', 'vod', '-hls_segment_type', 'mpegts',
    '-hls_flags', 'independent_segments', '-hls_segment_filename', prefix + '%03d.ts', playlist];
}

// The HLS muxer cuts on keyframes. Reject long GOPs and truncated output
// before publishing. Declare measured TS bandwidth including audio and overhead.
export function checkCopyPlaylist(dir, playlist, duration) {
  const text = fs.readFileSync(path.join(dir, playlist), 'utf8');
  let total = 0;
  let peak = 0;
  for (const [, seconds, file] of text.matchAll(/#EXTINF:([\d.]+),[^\n]*\n([^\r\n]+)/g)) {
    const sec = Number(seconds);
    if (!(sec > 0 && sec <= 8)) throw Error('Unsuitable keyframe spacing');
    const size = fs.statSync(path.join(dir, file)).size;
    if (!size) throw Error('Empty HLS segment');
    peak = Math.max(peak, Math.ceil(size * 8 / sec));
    total += sec;
  }
  if (!peak || !text.includes('#EXT-X-ENDLIST') || (duration && Math.abs(total - duration) > 2)) {
    throw Error('Incomplete copied playlist');
  }
  return peak;
}
