export const MANUAL_LANES = [1, 2, 4, 6];
export const MAX_LANES = MANUAL_LANES.at(-1);

export function retryDelay(header, now = Date.now()) {
  if (!header) return 0;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

export function uploadPolicy(count, auto, chunkMB) {
  // Preserve the backoff ladder for existing multipart sessions.
  const steps = [...MANUAL_LANES, 8, 12, 16].filter(n => n < count).concat(count);
  let index = steps.indexOf(Math.min(6, count));
  let previous = null;
  let lastTime = 0;
  let lastBytes = 0;
  let holdUntil = 0;
  let best = 0;
  let size = auto ? 10 : chunkMB;
  return {
    get limit() { return auto ? steps[index] : count; },
    get chunkMB() { return size; },
    throttle(now, delay) {
      if (!auto) return;
      index = Math.max(0, index - 1);
      previous = null;
      best = 0;
      size = 10;
      holdUntil = now + delay + 30000;
    },
    sample(now, bytes, unfinished) {
      if (!auto || now - lastTime < 10000) return;
      const rate = Math.max(0, bytes - lastBytes) / (now - lastTime) * 1000;
      lastTime = now;
      lastBytes = bytes;
      if (now < holdUntil || unfinished < steps[index]) return;
      const perLane = rate / steps[index] / 1024 ** 2;
      size = Math.min(chunkMB, perLane >= 5 ? 50 : perLane >= 2 ? 20 : 10);
      if ((previous !== null && rate < previous * 1.05) || (best && rate < best * 0.75)) {
        index = Math.max(0, index - 1);
        previous = null;
        best = 0;
        holdUntil = now + 30000;
      } else if (rate && steps[index + 1] <= unfinished) {
        previous = rate;
        index++;
      } else {
        previous = null;
        best = Math.max(rate, best);
      }
    },
  };
}
