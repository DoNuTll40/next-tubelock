export const DIRECT_UPLOAD_LIMIT = 64 * 1024 * 1024;

export function retryAfterMs(response, now = Date.now()) {
  const value = response.headers.get('Retry-After')?.trim();
  if (value && /^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 3000;
}

// Per batch. Every HTTP attempt (including session chunks and retries) must
// acquire a slot, so a burst of 429s cannot restart all six requests together.
export function createUploadLimiter(copy, {
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = console.log,
} = {}) {
  const max = copy ? 6 : 2;
  let limit = max;
  let active = 0;
  let pausedUntil = 0;
  let successes = 0;
  const waiting = new Set();

  function resize(next) {
    if (next !== limit) log('[OneDrive upload] parallel requests: ' + limit + ' -> ' + next);
    limit = next;
    successes = 0;
  }

  async function run(send, backoff) {
    for (;;) {
      const wait = pausedUntil - now();
      if (wait > 0) await sleep(wait);
      else if (active >= limit) await new Promise(resolve => waiting.add(resolve));
      else break;
    }
    active++;
    try {
      const response = await send();
      const time = now();
      if (response.status === 429) {
        // Reduce once per cooldown, but honor the longest Retry-After.
        if (time >= pausedUntil) resize(Math.max(1, Math.floor(limit / 2)));
        pausedUntil = Math.max(pausedUntil, time + Math.max(backoff, retryAfterMs(response, time)));
      } else if (response.ok && time >= pausedUntil && limit < max && ++successes >= 30) {
        resize(limit + 1);
      }
      return response;
    } finally {
      active--;
      for (const wake of waiting) wake();
      waiting.clear();
    }
  }

  return { max, run };
}
