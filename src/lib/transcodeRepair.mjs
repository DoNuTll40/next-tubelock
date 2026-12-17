// The combined lane owns all SD qualities, storyboards and audio extras.
// Older split runs can still repair one storyboard group independently.
const targets = {
  combined_sd: ['fast_sd', 'SD + Storyboard + Hi-Res / Dolby'],
  fast_sd: ['preview', '144p + Storyboard SD'],
  sd: ['standard', '240p–480p + Storyboard HD'],
  hd: ['hd', '720p'],
  fhd: ['fhd', '1080p'],
  qhd: ['qhd', '1440p (2K)'],
  uhd: ['uhd', '2160p (4K)'],
  sd_extras: ['sd_extras', 'Hi-Res / Dolby'],
};

// Older runs only stored the finalizer summary. Never inspect the free-form
// FFmpeg log after the colon or infer a failure from an absent resolution.
function legacyFailures(message) {
  const summary = String(message || '').split(/[:\r\n]/, 1)[0].trim();
  const match = /^บาง Lane ล้มเหลว \((.+)\)$/.exec(summary);
  if (!match) return [];
  return match[1].split(/,\s*/).map(item =>
    /^([a-z_]+)\((?:failure|cancelled)\)$/.exec(item)?.[1] || ''
  );
}

export function hlsAvailability(video, now = Date.now()) {
  if (video.status !== 'READY') return null;
  const ready = [...new Set((Array.isArray(video.ready_qualities) ? video.ready_qualities : [])
    .map(q => q?.name).filter(name => typeof name === 'string' && name))]
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const progress = Number(video.transcode_progress);
  const { failed_jobs, repair } = video.lane_progress || {};
  const failures = Array.isArray(failed_jobs) ? failed_jobs : legacyFailures(video.error_message);
  const jobs = new Set(failures.map(job => String(job).replace(/^(?:plan|merge)_/, '')));
  const known = jobs.size > 0 && [...jobs].every(job => Object.hasOwn(targets, job));
  const selected = Object.entries(targets).filter(([job]) => jobs.has(job)).map(([, target]) => target);

  // A dispatched run can spend time waiting for a runner before its first DB
  // update. Expire unstarted claims so a failed plan can be retried.
  const queued = Boolean(repair && now - repair.at < 15 * 60 * 1000);
  // Old only_lane runs retain 100 from the previous run. Studio list rows
  // contain the stage summary but not the full ready_qualities metadata.
  const legacyRunning = progress === 100 && video.stage_detail?.match(/กำลังหั่น (\d+p)\b/);
  const active = queued || Boolean(legacyRunning) || (ready.length > 0 && progress > 0 && progress < 100);
  if (!active && !failures.length && !video.stage_detail?.startsWith('พร้อมรับชมบางความละเอียด')) return null;

  const canRepair = !active && progress === 100 && known && ready.length > 0 && video.raw_file_name?.trim();
  return {
    ready,
    active,
    failed: active ? [] : selected.map(([, label]) => label),
    repairing: active && Array.isArray(repair?.lanes) ? Object.values(targets)
      .filter(([lane]) => repair.lanes.includes(lane)).map(([, label]) => label)
      : legacyRunning ? [legacyRunning[1]] : [],
    onlyLane: canRepair ? selected.map(([lane]) => lane).join(',') : null,
  };
}
