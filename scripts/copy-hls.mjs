import fs from 'node:fs';
import path from 'node:path';
import { getRenditionDimensions, supportsRendition } from '../src/lib/transcodeResolution.mjs';

const minCopyMbps = {
  h264: { 720: 5, 1080: 10, 1440: 15, 2160: 20 },
  hevc: { 720: 3, 1080: 6, 1440: 10, 2160: 12 },
};

export function copyTier(video, bps) {
  const avc = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' &&
    ['Constrained Baseline', 'Baseline', 'Main', 'High'].includes(video.profile);
  const hevc = video.codec_name === 'hevc' && ['Main', 'Main 10'].includes(video.profile) &&
    ['yuv420p', 'yuv420p10le'].includes(video.pix_fmt);
  if ((!avc && !hevc) ||
      !['progressive', 'unknown', undefined].includes(video.field_order) ||
      !['1:1', 'N/A', undefined].includes(video.sample_aspect_ratio)) return null;
  const { width, height } = video;
  for (const tier of [2160, 1440, 1080, 720]) {
    if (!supportsRendition(width, height, tier)) continue;
    const target = getRenditionDimensions(width, height, tier);
    return width === target.width && height === target.height &&
      bps >= minCopyMbps[video.codec_name][tier] * 1_000_000 ? tier : null;
  }
  return null;
}

export function copyHlsArgs(input, audioArgs, prefix, playlist, hevcInit = null) {
  return ['-y', '-xerror', '-i', input, '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy', ...(hevcInit ? ['-tag:v', 'hvc1'] : []), ...audioArgs, '-f', 'hls', '-hls_time', '4',
    '-hls_playlist_type', 'vod', '-hls_segment_type', hevcInit ? 'fmp4' : 'mpegts',
    ...(hevcInit ? ['-hls_fmp4_init_filename', hevcInit] : []),
    '-hls_flags', 'independent_segments', '-hls_segment_filename', prefix + (hevcInit ? '%03d.m4s' : '%03d.ts'), playlist];
}

// The HLS muxer cuts on keyframes. Reject long GOPs and truncated output
// before publishing. Declare measured segment bandwidth including audio and overhead.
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
