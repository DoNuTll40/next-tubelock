export function getActiveVideoUpload(status, reportedProgress) {
  const value = Math.round(Number(reportedProgress));
  const progress = Number.isFinite(value) && value > 0 ? Math.min(value, 100) : null;

  switch (status) {
    case 'UPLOADING':
    case 'QUEUED':
      return { status, progress: null };
    case 'PROCESSING':
    case 'TRANSCODING':
      return { status, progress };
    case 'READY':
      // The first playable rendition unlocks playback before the HLS worker finishes.
      return progress !== null && progress < 100 ? { status, progress } : null;
    default:
      return null;
  }
}
