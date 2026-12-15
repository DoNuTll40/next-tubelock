// audio-subtitle-worker.js produces 16 kHz mono, constant bitrate MPEG-2 Layer III.
// Each frame contains 576 samples (36 ms). A 30 s cache entry holds 15,000 peak + RMS bytes (30 KB).
const FRAME_MS = 36;
const FRAME_SAMPLES = 576;
const CHUNK_MS = 30_000;
const PEAK_MS = 2;
const SAMPLES_PER_PEAK = PEAK_MS * 16;
const CHUNK_PEAKS = CHUNK_MS / PEAK_MS;
// A full 110 minute edit fits in 6.6 MB. Cap high-resolution chunks at 6 h.
const MAX_CHUNKS = 720;
const MAX_DECODE_CHUNKS = 4;
const IDLE_MS = 300_000;
const READ_ERROR = 'โหลดคลื่นเสียงไม่สำเร็จ กรุณาลองอีกครั้ง';
const FORMAT_ERROR = 'รูปแบบไฟล์เสียงไม่รองรับการแสดงคลื่นเสียง';
let recentTrack;

async function readAudio(videoId, start, end, signal, priority = 'auto') {
  const response = await fetch(`/api/videos/${encodeURIComponent(videoId)}/subtitle-audio`, {
    headers: { Range: `bytes=${start}-${end - 1}` },
    cache: 'no-store',
    priority,
    signal,
  }).catch(() => null);
  signal?.throwIfAborted();
  if (response?.status === 404) throw new Error('ยังไม่มีไฟล์เสียงสำหรับวิดีโอนี้ ลองทำซับด้วย AI ก่อน');
  if (response?.status === 401) throw new Error('กรุณาเข้าสู่ระบบอีกครั้งเพื่อดูคลื่นเสียง');
  if (response?.status !== 206) throw new Error(READ_ERROR);
  const bytes = await response.arrayBuffer().catch(() => null);
  signal?.throwIfAborted();
  if (!bytes?.byteLength) throw new Error(READ_ERROR);
  return new Uint8Array(bytes);
}

function parseTrack(bytes) {
  // Skip variable-length ID3 tags and FFmpeg's optional Info frame. At 32 kbps
  // the Info frame is larger than a normal frame, so read its own bitrate.
  const tag = (i, name) => [...name].every((c, j) => bytes[i + j] === c.charCodeAt(0));
  let offset = 0;
  if (tag(0, 'ID3')) {
    offset = 10 + bytes.slice(6, 10).reduce((size, byte) => size * 128 + byte, 0);
  }
  function frameLength(i) {
    if (bytes[i] !== 0xff || bytes[i + 1] !== 0xf3 || (bytes[i + 2] & 14) !== 8 ||
        (bytes[i + 3] & 0xc0) !== 0xc0) throw new Error(FORMAT_ERROR);
    const kbps = [0, 8, 16, 24, 32, 40, 48, 56, 64][bytes[i + 2] >> 4];
    if (!kbps) throw new Error(FORMAT_ERROR);
    return kbps * FRAME_MS / 8;
  }
  if (tag(offset + 13, 'Xing')) throw new Error(FORMAT_ERROR);
  if (tag(offset + 13, 'Info')) offset += frameLength(offset);
  const frameBytes = frameLength(offset);
  if (![144, 288].includes(frameBytes) || frameLength(offset + frameBytes) !== frameBytes) {
    throw new Error(FORMAT_ERROR);
  }
  return { frameBytes, offset };
}

function byteSpan(track, first, last) {
  // Warm up MP3's bit reservoir before the requested point. Work in whole
  // frames to prevent accumulating rounding error on long videos.
  const frame = Math.max(0, Math.floor(first * CHUNK_MS / FRAME_MS) - 12);
  const after = Math.ceil((last + 1) * CHUNK_MS / FRAME_MS) + 4;
  const start = track.offset + frame * track.frameBytes;
  const end = track.offset + after * track.frameBytes;
  return { frame, start, end };
}

async function decodeChunks(track, first, last, bytes, byteOffset, signal) {
  const { frame, start, end } = byteSpan(track, first, last);
  const data = bytes.slice(start - byteOffset, end - byteOffset);
  const context = new OfflineAudioContext(1, 1, 16_000);
  const audio = await context.decodeAudioData(data.buffer).catch(() => null);
  signal?.throwIfAborted();
  if (!audio) throw new Error(FORMAT_ERROR);
  const pcm = audio.getChannelData(0);
  // Without the Info frame Web Audio decodes the LAME encoder delay (576
  // samples) and Layer III decoder delay (529 samples) as part of the signal.
  let sample = first * CHUNK_MS * 16 - frame * FRAME_SAMPLES + 1105;
  for (let i = first; i <= last; i++) {
    const peaks = new Uint8Array(CHUNK_PEAKS);
    const rms = new Uint8Array(CHUNK_PEAKS);
    for (let j = 0; j < CHUNK_PEAKS; j++) {
      const until = Math.min(sample + SAMPLES_PER_PEAK, pcm.length);
      let max = 0;
      let sumSq = 0;
      const count = until - sample;
      while (sample < until) {
        const v = pcm[sample++];
        const a = Math.abs(v);
        if (a > max) max = a;
        sumSq += v * v;
      }
      peaks[j] = Math.round(Math.min(1, max) * 255);
      rms[j] = count > 0 ? Math.round(Math.min(1, Math.sqrt(sumSq / count)) * 255) : 0;
    }
    track.chunks.set(i, { peaks, rms });
    if (track.chunks.size > MAX_CHUNKS) track.chunks.delete(track.chunks.keys().next().value);
  }
}

// Share overlapping ranges between the navigator and the detail view. If the
// owner pans away and aborts a request, active callers can pick it back up.
async function shareRead(track, first, last, signal, read) {
  const active = track.pending.get(first);
  if (active) {
    try {
      await active;
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
    signal?.throwIfAborted();
    return;
  }
  const job = read();
  for (let i = first; i <= last; i++) track.pending.set(i, job);
  try {
    await job;
  } finally {
    for (let i = first; i <= last; i++) track.pending.delete(i);
  }
}

async function openTrack(videoId, openingLast, signal) {
  signal?.throwIfAborted();
  if (typeof OfflineAudioContext === 'undefined') throw new Error('เบราว์เซอร์นี้ไม่รองรับคลื่นเสียง');
  if (recentTrack?.videoId !== videoId || recentTrack.expires <= Date.now()) {
    recentTrack = { videoId, chunks: new Map(), pending: new Map() };
  }
  const track = recentTrack;
  track.expires = Date.now() + IDLE_MS;
  while (!track.frameBytes) {
    // Share the single header read and the initial visible range as one job.
    await shareRead(track, -1, -1, signal, async () => {
      const length = openingLast < 0 ? 8192 : ((openingLast + 1) * CHUNK_MS + 1000) * 8;
      const header = await readAudio(videoId, 0, length, signal);
      const format = parseTrack(header);
      if (openingLast >= 0) {
        const frames = Math.floor((header.byteLength - format.offset) / format.frameBytes);
        const complete = Math.floor((frames - 4) * FRAME_MS / CHUNK_MS);
        track.openingLast = Math.max(openingLast, Math.min(complete, 6) - 1);
        await decodeChunks({ ...track, ...format }, 0, track.openingLast, header, 0, signal);
      }
      Object.assign(track, format);
    });
  }
  return track;
}

async function fillChunks(track, first, last, signal, priority) {
  for (let i = first; i <= last; i++) {
    while (!track.chunks.has(i)) {
      signal?.throwIfAborted();
      let through = i;
      while (through < last && !track.chunks.has(through + 1) && !track.pending.has(through + 1)) through++;
      await shareRead(track, i, through, signal, async () => {
        const { start, end } = byteSpan(track, i, through);
        const bytes = await readAudio(track.videoId, start, end, signal, priority);
        // Large requests keep HTTP overhead down. Decode smaller slices so a
        // single PCM buffer never has to hold the entire video.
        for (let j = i; j <= through; j += MAX_DECODE_CHUNKS) {
          await decodeChunks(track, j, Math.min(j + MAX_DECODE_CHUNKS - 1, through), bytes, start, signal);
        }
      });
    }
  }
}

function detailWindow({ videoId, startMs, endMs, durationMs }) {
  const first = Math.floor(Math.max(0, startMs) / CHUNK_MS);
  const last = Math.ceil(Math.min(endMs, durationMs || endMs) / CHUNK_MS) - 1;
  if (!videoId || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
      last < first || last - first >= 6) return null;
  return { first, last };
}

function joinChunks(track, first, last) {
  const total = (last - first + 1) * CHUNK_PEAKS;
  const peaks = new Float32Array(total);
  const rms = new Float32Array(total);
  for (let i = first; i <= last; i++) {
    const chunk = track.chunks.get(i);
    const base = (i - first) * CHUNK_PEAKS;
    for (let j = 0; j < CHUNK_PEAKS; j++) {
      peaks[base + j] = chunk.peaks[j] / 255;
      rms[base + j] = chunk.rms[j] / 255;
    }
  }
  return { startMs: first * CHUNK_MS, endMs: (last + 1) * CHUNK_MS, peaks, rms };
}

export function getCachedSubtitlePeaks(options) {
  const track = recentTrack;
  const window = detailWindow(options);
  if (!window || track?.videoId !== options.videoId || track.expires <= Date.now()) return null;
  // Following the playhead should keep the full edit warm on long sessions.
  track.expires = Date.now() + IDLE_MS;
  let { first, last } = window;
  const saved = track.detail;
  if (saved && saved.startMs <= first * CHUNK_MS && saved.endMs >= (last + 1) * CHUNK_MS) return saved;
  for (let i = first; i <= last; i++) if (!track.chunks.has(i)) return null;
  // A little overdraw avoids allocations as the user scrolls back and forth.
  if (track.chunks.has(first - 1)) first--;
  if (track.chunks.has(last + 1)) last++;
  track.detail = joinChunks(track, first, last);
  return track.detail;
}

export async function loadSubtitlePeaks(options) {
  const { videoId, signal } = options;
  const window = detailWindow(options);
  if (!window) throw new Error(READ_ERROR);
  const { first, last } = window;
  const track = await openTrack(videoId, first === 0 ? last : -1, signal);
  await fillChunks(track, first, last, signal, 'auto');
  let through = last;
  while (first === 0 && through < track.openingLast && track.chunks.has(through + 1)) through++;
  return joinChunks(track, first, through);
}

// Aggregate on a fixed time grid independent of zoom or browser width. Preserve
// transient peaks, including in a partial final chunk, and publish snapshots.
export async function loadSubtitleOverview({ videoId, durationMs, onProgress, signal }) {
  if (!videoId || !Number.isFinite(durationMs) || durationMs <= 0) throw new Error(READ_ERROR);
  const track = await openTrack(videoId, 0, signal);
  const chunks = Math.ceil(durationMs / CHUNK_MS);
  const bins = Math.min(100_000, Math.ceil(durationMs / 100));
  const peaks = new Float32Array(bins);
  const rmsSqSum = new Float32Array(bins);
  const rmsCount = new Uint16Array(bins);
  const done = new Set();
  function include(index, detail) {
    const offset = index * CHUNK_MS;
    for (let i = 0; i < detail.peaks.length; i++) {
      const bin = Math.floor((offset + i * PEAK_MS) * bins / durationMs);
      if (bin >= bins) break;
      const p = detail.peaks[i] / 255;
      const r = detail.rms[i] / 255;
      if (p > peaks[bin]) peaks[bin] = p;
      rmsSqSum[bin] += r * r;
      rmsCount[bin]++;
    }
    done.add(index);
  }
  function publish() {
    signal?.throwIfAborted();
    track.expires = Date.now() + IDLE_MS;
    const rms = new Float32Array(bins);
    for (let i = 0; i < bins; i++) {
      if (rmsCount[i]) rms[i] = Math.sqrt(rmsSqSum[i] / rmsCount[i]);
    }
    onProgress({ startMs: 0, endMs: durationMs, peaks: peaks.slice(), rms, progress: done.size / chunks, error: '' });
  }
  for (const [index, detail] of track.chunks) if (index < chunks) include(index, detail);
  if (done.size) publish();

  // 1.92 MB plus a few warm-up frames, below the route's 2 MiB range limit.
  const batch = track.frameBytes === 144 ? 16 : 8;
  for (let first = 0; first < chunks; first += batch) {
    const last = Math.min(chunks - 1, first + batch - 1);
    const count = done.size;
    for (let i = first; i <= last; i++) {
      if (done.has(i)) continue;
      if (!track.chunks.has(i)) await fillChunks(track, i, last, signal, 'low');
      include(i, track.chunks.get(i));
    }
    if (done.size > count) publish();
  }
}
