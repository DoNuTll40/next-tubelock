import fs from 'node:fs';
import path from 'node:path';
import {
  getRenditionBitratePlan, getRenditionDimensions, supportsRendition, getSdEncodeProfile, getSdRenditionTiers,
} from '../src/lib/transcodeResolution.mjs';
import {
  DEFAULT_HLS_SEGMENT_SEC, getShardInitFileName, getShardManifestFileName, getShardSegmentPrefix, parseHlsShardManifest, shardFmp4Args,
} from '../src/lib/uhdShards.mjs';

export function storyboardSizes(width, height) {
  const scale = 160 / Math.max(width, height);
  const even = n => Math.max(2, 2 * Math.round(n * scale / 2));
  const sd = { width: even(width), height: even(height) };
  return { sd, hd: { width: sd.width * 2, height: sd.height * 2 } };
}

export function sdSliceArgs({ meta, shard, input, audio, keyframes, toneMap, group }) {
  const { srcWidth: width, srcHeight: height, isHdr } = meta;
  const { startSec, endSec, index } = shard;
  const seconds = (endSec ?? meta.duration) - startSec;
  const alignment = group ? DEFAULT_HLS_SEGMENT_SEC : 500;
  if (startSec % alignment || (endSec != null && endSec % alignment) || seconds <= 0) {
    throw Error('Invalid SD slice boundary');
  }
  const tiers = group === 'preview' ? [144] : group === 'standard'
    ? [240, 360, 480].filter(t => supportsRendition(width, height, t))
    : [144, ...getSdRenditionTiers(width, height)];
  const tileSizes = storyboardSizes(width, height);
  const sheets = [['sd',10,3], ['hd',5,2]]
    .filter(([label]) => !group || label === (group === 'preview' ? 'sd' : 'hd'));
  const outputs = [];
  // Each sheet is owned by the slice containing its first frame. When an HLS
  // cut bisects a sheet, finish that sheet from the same local source in a
  // separate pass. The next runner skips ahead to the next whole sheet.
  const filters = ['[0:V:0]split=' + tiers.length + tiers.map(t => '[v' + t + ']').join('')];
  const sheetFilters = [];
  const sheetOutputs = [];
  const repairs = {};
  const qualities = tiers.map(tier => {
    const name = tier + 'p';
    const dims = getRenditionDimensions(width, height, tier);
    const profile = getSdEncodeProfile(width, height, { isPass1: tier === 144 });
    const plan = getRenditionBitratePlan({ width, height, sourceVideoBitrateBps: meta.videoBitrate }, tier);
    const sharpen = tier !== 144 && profile.sharpenFilter ? ',' + profile.sharpenFilter : '';
    filters.push(`[v${tier}]scale=${dims.width}:${dims.height}:flags=lanczos${toneMap},format=yuv420p${sharpen}[o${tier}]`);
    outputs.push('-map', '[o' + tier + ']', ...(meta.hasAudio ? ['-map', '0:a:0?'] : []),
      '-c:v', 'libx264', '-preset', profile.preset, '-profile:v', 'high', '-level', plan.level,
      ...keyframes, ...(profile.x264Params ? ['-x264-params', profile.x264Params] : []),
      ...(Number.isFinite(profile.crf) ? ['-crf', String(profile.crf)] : ['-b:v', plan.bitrateK + 'k']),
      '-maxrate', plan.maxrateK + 'k', '-bufsize', plan.bufsizeK + 'k',
      ...(isHdr ? ['-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv'] : []),
      ...(!keyframes.includes('-fps_mode') ? ['-fps_mode', 'cfr'] : []),
      ...(endSec != null ? ['-t', String(seconds)] : []),
      ...audio, '-f','hls','-hls_time','4','-hls_playlist_type','vod','-hls_flags','independent_segments',
      ...(isHdr ? ['-hls_segment_type','fmp4',...(shard.count > 1 ? shardFmp4Args(startSec) :
        ['-avoid_negative_ts','disabled','-hls_segment_options','movflags=+negative_cts_offsets']),
        '-hls_fmp4_init_filename', getShardInitFileName(name, index)] : []),
      '-hls_segment_filename', getShardSegmentPrefix(name, index) + (isHdr ? '%03d.m4s' : '%03d.ts'),
      name + '.m3u8');
    return { name, ...dims, tier, bitrate: plan.manifestBitrate, is_hdr: false, is_fmp4: isHdr,
      audio_channels: meta.audioChannels, audio_layout: meta.audioLayout };
  });
  const sprites = [];
  let storyboardStart = startSec;
  let storyboardSeconds = seconds;
  for (const [label, grid, quality] of sheets) {
    const size = tileSizes[label].width + ':' + tileSizes[label].height;
    const span = grid * grid * 5;
    const offset = Math.ceil(startSec / span);
    const first = 1 + offset;
    const count = Math.ceil((endSec ?? meta.duration) / span) - offset;
    if (count <= 0) continue;
    storyboardStart = offset * span;
    storyboardSeconds = Math.min(meta.duration - storyboardStart, count * span);
    // Pad past the last sample, then trim to exactly the number of VTT cues.
    const filter = seconds => `tpad=stop_mode=clone:stop_duration=6,fps=1/5:start_time=0:round=up,trim=end_frame=${Math.ceil(seconds / 5)},scale=${size}${toneMap},setsar=1,format=yuvj420p,tile=${grid}x${grid}`;
    sheetFilters.push(`[0:V:0]${filter(storyboardSeconds)}[o${label}]`);
    sheetOutputs.push('-map', '[o' + label + ']', '-fps_mode', 'passthrough', '-q:v', String(quality),
      '-frames:v', String(count), '-start_number', String(first), 'sprite_' + label + '_%03d.jpg');
    for (let i = first; i < first + count; i++) {
      const file = `sprite_${label}_${String(i).padStart(3, '0')}.jpg`;
      sprites.push(file);
      const start = (i - 1) * span;
      const length = Math.min(span, meta.duration - start);
      repairs[file] = ['-y', '-ss', String(start), '-t', String(length), '-i', input,
        '-vf', filter(length), '-frames:v', '1', '-q:v', String(quality), '-update', '1', file];
    }
  }
  const seek = ['-y', '-xerror', '-ss', String(startSec)];
  const args = [...seek, '-i', input, '-filter_complex', filters.join(';'), ...outputs];
  const storyboardArgs = sprites.length
    ? ['-y', '-xerror', '-ss', String(storyboardStart), '-t', String(storyboardSeconds),
      '-i', input, '-filter_complex', sheetFilters.join(';'), ...sheetOutputs]
    : null;
  return { args, storyboardArgs, storyboardSeconds, qualities, seconds, sprites, repairs, tileSizes };
}

export async function publishStoryboard(dir, plan, encode, upload) {
  if (!plan.storyboardArgs) return true;
  const files = [];
  try {
    try {
      await encode(plan.storyboardArgs);
    } catch (err) {
      console.warn('Storyboard pass failed, checking individual sheets:', err.message);
    }
    for (const file of plan.sprites) {
      const source = path.join(dir, file);
      const valid = () => {
        if (!fs.existsSync(source)) return false;
        const bytes = fs.readFileSync(source);
        return bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
      };
      if (!valid()) {
        console.warn('Repairing storyboard sheet', file);
        await encode(plan.repairs[file]);
        if (!valid()) throw Error('Missing or truncated ' + file);
      }
      files.push(file);
      if (file.startsWith('sprite_sd_')) {
        const alias = file.replace('_sd_', '_');
        fs.copyFileSync(source, path.join(dir, alias));
        files.push(alias);
      }
    }
    try { await upload(files); }
    catch { await upload(files); }
    return true;
  } catch (err) {
    console.warn('Storyboard unavailable, preserving HLS:', err.message);
    return false;
  }
}

export function stageSdSlice(dir, plan, shard, meta, runId, storyboardReady = true, job) {
  for (const quality of plan.qualities) {
    const playlist = path.join(dir, quality.name + '.m3u8');
    const parsed = parseHlsShardManifest(fs.readFileSync(playlist, 'utf8'), {
      qualityName: quality.name, shardIndex: shard.index, shardCount: shard.count, isFmp4: meta.isHdr,
    });
    const summary = `${quality.name} shard ${shard.index + 1}/${shard.count}: ${parsed.totalDurationSec}s vs expected ${plan.seconds}s (${parsed.segments.length} segments)`;
    console.log('[SD check]', summary);
    if (Math.abs(parsed.totalDurationSec - plan.seconds) > 2) throw Error('SD duration mismatch: ' + summary);
    const manifest = { ...parsed, qualityMeta: quality, runId, storyboardReady,
      ...(job && { schema: 2, videoId: job.videoId, versionId: job.versionId, endSec: shard.startSec + plan.seconds }),
      sdTiers: plan.qualities.map(q => q.tier), startSec: shard.startSec, seconds: plan.seconds,
      videoMeta: { tileSizes: plan.tileSizes, duration: meta.duration, resolution: meta.resolutionLabel, fps: meta.fps,
        codec: meta.codec, bitrate: meta.bitrate, audio_channels: meta.audioChannels } };
    fs.writeFileSync(path.join(dir, getShardManifestFileName(quality.name, shard.index)), JSON.stringify(manifest));
    fs.unlinkSync(playlist);
  }
  return fs.readdirSync(dir).filter(name => /^(stream_|init_|shard_)/.test(name));
}
