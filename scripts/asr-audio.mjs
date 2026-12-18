import { runFFmpegWithProgress } from './worker-utils.js';
import { assertAudioSamples } from './audio-check.mjs';

const sync = 'aresample=async=1:first_pts=0';
// Apply the envelope once, before slicing. Leave the noise floor and normal
// speech alone, lift quiet speech by up to 4 dB, and reserve 3 dB for MP3 peaks.
const speechFilter = [
  // Keep stereo downmix gain consistent with the original 16-bit mono track.
  sync + ':osr=16000:ochl=mono:osf=fltp:rematrix_maxval=1',
  'compand=attacks=0.01:decays=0.16:points=-90/-90|-68/-68|-52/-48|-36/-32|-20/-20|0/0:soft-knee=2:volume=-68',
  'alimiter=limit=0.707946:attack=5:release=60:level=0:latency=1',
].join(',');

export async function canReuseSubtitleAudio(file) {
  try {
    await assertAudioSamples(file, 'cached audio.mp3');
    return true;
  } catch (error) {
    console.warn(error.message);
    return false;
  }
}

export async function prepareSubtitleAudio({ source, sourceOptions = [], seekAudioPath = null, cachePath, durationSec, logger }) {
  const audio = filter => ['-map', '0:a:0', '-af', filter, '-ac', '1', '-ar', '16000'];
  if (!seekAudioPath && !cachePath) return;
  // audio.mp3 is also used for editing and future runs. Never store the boost there.
  await runFFmpegWithProgress([
    '-y', ...sourceOptions, '-i', source,
    ...(seekAudioPath ? [...audio(speechFilter), '-c:a', 'pcm_s16le', seekAudioPath] : []),
    ...(cachePath ? [...audio(sync), '-c:a', 'libmp3lame', '-b:a', '32k', cachePath] : []),
  ], {
    durationSec,
    stepLabel: seekAudioPath
      ? 'เตรียมเสียงถอดซับ • เพิ่มเสียงเบาสูงสุด 4 dB และจำกัดพีค'
      : 'สกัดไฟล์เสียง audio.mp3 (ไม่บูตเสียง)',
    logger,
  });
  if (seekAudioPath) await assertAudioSamples(seekAudioPath, 'subtitle WAV');
  if (cachePath) await assertAudioSamples(cachePath, 'new audio.mp3');
}

export function sliceAudioToMp3Chunk(seekAudioPath, startSec, lenSec, outPath, options = {}) {
  // All segments, including retries, seek in the same sample-aligned PCM file.
  return runFFmpegWithProgress([
    '-y', '-ss', String(startSec), '-t', String(lenSec), '-i', seekAudioPath,
    '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k', outPath,
  ], { ...options, durationSec: lenSec });
}
