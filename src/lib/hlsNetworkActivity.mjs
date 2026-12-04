const BUCKET_COUNT = 28;
const BUCKET_MS = 1000;
const BYTES_PER_KB = 1024;

export function createHlsNetworkActivity(now = () => performance.now()) {
  const startedAt = now();
  const bytesBySecond = new Map();
  let bitrateKbps = 0;

  function currentSecond() {
    const second = Math.floor((now() - startedAt) / BUCKET_MS);
    const firstKeptSecond = second - BUCKET_COUNT;
    for (const storedSecond of bytesBySecond.keys()) {
      if (storedSecond >= firstKeptSecond) break;
      bytesBySecond.delete(storedSecond);
    }
    return second;
  }

  function recordFragment({ frag, part, payload } = {}) {
    // For partial segments, frag.stats aggregates previously loaded parts.
    const loadedBytes = (part ?? frag)?.stats?.loaded;
    const bytes = Number.isFinite(loadedBytes) && loadedBytes > 0
      ? loadedBytes
      : payload?.byteLength;
    if (!Number.isFinite(bytes) || bytes <= 0) return;

    const second = currentSecond();
    bytesBySecond.set(second, (bytesBySecond.get(second) ?? 0) + bytes);

    const duration = part?.duration ?? frag?.duration;
    if (frag?.type === 'main' && frag.sn !== 'initSegment' && Number.isFinite(duration) && duration > 0) {
      bitrateKbps = Math.round((bytes * 8) / (duration * 1000));
    }
  }

  function read() {
    const firstSecond = currentSecond() - BUCKET_COUNT;
    const history = Array.from({ length: BUCKET_COUNT }, (_, index) => {
      const second = firstSecond + index;
      return second < 0 ? null : (bytesBySecond.get(second) ?? 0) / BYTES_PER_KB;
    });

    return { history, bitrateKbps };
  }

  return { recordFragment, read };
}
