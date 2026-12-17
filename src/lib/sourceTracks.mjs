// Read container metadata independently of the browser's playback codecs.
// Bound frame sampling so opening a long movie doesn't scan the entire file.
export async function readSourceTracks(file) {
  const { Input, BlobSource, ALL_FORMATS } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const [video, audio, duration] = await Promise.all([
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack().catch(() => undefined),
      input.getDurationFromMetadata().catch(() => null),
    ]);
    if (!video) return {};
    const [codec, width, height, rate, audioCodec, audioBitrate] = await Promise.all([
      video.getCodec().catch(() => null),
      video.getDisplayWidth().catch(() => null),
      video.getDisplayHeight().catch(() => null),
      video.computeFrameRateMetrics({ targetPacketCount: 256 }).catch(() => null),
      audio?.getCodec().catch(() => null),
      audio?.getAverageBitrate().catch(() => null),
    ]);
    const fps = rate?.averageFrameRate;
    return {
      width, height, duration,
      codec: codec === 'avc' ? 'h264' : codec || '',
      fps: Number.isFinite(fps) && fps > 0 ? Number(fps.toFixed(3)) : 0,
      estimatedFps: !rate?.frameRateIsConstant,
      audioCodec: audio === null ? 'none' : (audioCodec || '')
        .replace(/^pcm-([sf]\d+)$/, 'pcm_$1le').replace(/^pcm-/, 'pcm_'),
      audioBitrate: audioBitrate > 0 ? audioBitrate : 0,
    };
  } finally {
    input.dispose();
  }
}

export function formatSourceCodec(codec) {
  if (!codec || codec === 'unknown') return 'รอตรวจ';
  if (codec === 'none') return 'ไม่มีแทร็กเสียง';
  return ({ h264: 'H.264', hevc: 'HEVC (H.265)' })[codec] || codec.toUpperCase();
}

export function formatSourceAudio({ audioCodec, audioBitrate }) {
  const bitrate = audioBitrate > 0 ? ' · ' + Math.round(audioBitrate / 1000) + ' kbps' : '';
  return formatSourceCodec(audioCodec) + bitrate;
}
