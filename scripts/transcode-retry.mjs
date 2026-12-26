export const FATAL_EXIT = 2;

// Keep ambiguous FFmpeg errors (including invalid/truncated range input),
// timeouts and unconfirmed resource kills eligible for the existing retry.
export function workerExitCode(error) {
  if (error.code === 'ENOSPC' || error.code === 'EDQUOT' ||
      (error.code === 'ENOENT' && ['ffmpeg', 'ffprobe'].includes(error.path))) return FATAL_EXIT;
  if (/^FFmpeg exited with code \d+:/i.test(error.message) &&
      /no space left on device|unknown (?:encoder|decoder) ['"]|(?:encoder|decoder) ['"][^'"]+['"] not found/i.test(error.message)) {
    return FATAL_EXIT;
  }
  return 1;
}

export async function runWithRetry(run, { now = Date.now, random = Math.random,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const started = now();
  const { code, retryAt = 0 } = await run();
  const elapsed = now() - started;
  if (!code || code === FATAL_EXIT || elapsed > 9600000) return code;
  const delay = Math.max((15 + Math.floor(random() * 30)) * 1000, retryAt - now());
  // The workflow gives the step 345 minutes, including its first attempt.
  if (elapsed + delay >= 345 * 60000) {
    console.warn('Retry-After exceeds remaining encode step time');
    return code;
  }
  console.warn('Retrying encode once after ' + Math.ceil(delay / 1000) + 's');
  await sleep(delay);
  return (await run()).code;
}
