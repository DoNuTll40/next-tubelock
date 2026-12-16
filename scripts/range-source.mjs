import http from 'node:http';
import { mkdir, open, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { retryDelay } from '../src/lib/uploadConcurrency.mjs';

const initialBlock = 4 * 1024 ** 2;
const sequentialBlock = 16 * 1024 ** 2;

// Present the concatenated OneDrive parts as one seekable file. FFmpeg
// translates timestamps into byte offsets using the container index.
function rangeReader(source, refresh, { now = Date.now, sleep = delay, cooldown } = {}) {
  const size = source.totalBytes;
  if (!Number.isSafeInteger(size) || size <= 0) throw Error('Unknown source size');
  const partsOf = s => s.isMultipart ? s.parts : [{ ...s, startOffset: 0, size: s.totalBytes }];
  let parts = partsOf(source);
  let bytes = 0;
  // A seek may open a second connection while the first is still waiting.
  // Observe the same Retry-After across all reads of this source in the worker.
  let blockedUntil = 0;
  let deferredMs = 0;

  async function waitForSource(signal) {
    for (;;) {
      signal.throwIfAborted();
      const remaining = blockedUntil - now();
      if (remaining > 0) {
        await sleep(Math.min(remaining, 2 ** 31 - 1), undefined, { signal });
        continue;
      }
      if (!cooldown) return;
      const ms = await cooldown.remaining();
      if (!ms) return;
      const time = now();
      const until = time + ms + Math.floor(Math.random() * 2000);
      deferredMs += Math.max(0, until - Math.max(time, blockedUntil));
      blockedUntil = Math.max(blockedUntil, until);
      console.log('[Range] shared OneDrive cooldown (ms):', ms);
    }
  }

  async function read(start, end, signal, blockSize = initialBlock, sink) {
    const index = parts.findIndex(p => start >= p.startOffset && start < p.startOffset + p.size);
    const part = parts[index];
    let first = start - part.startOffset;
    const last = Math.min(end - part.startOffset, part.size - 1, first + blockSize - 1);
    let renew = false;
    for (let attempt = 0; ; attempt++) {
      await waitForSource(signal);
      signal.throwIfAborted();
      let status;
      let retryAfter = 0;
      const stall = new AbortController();
      let timeout;
      const resetTimeout = () => {
        clearTimeout(timeout);
        timeout = setTimeout(() => stall.abort(), 120000);
      };
      try {
        if (renew) {
          const updated = partsOf(await refresh());
          if (updated.length !== parts.length || updated.some((p, i) =>
            p.id !== parts[i].id || p.size !== parts[i].size || p.startOffset !== parts[i].startOffset
          )) throw Error('Source changed during download');
          parts = updated;
          renew = false;
          signal.throwIfAborted();
        }
        resetTimeout();
        const response = await fetch(parts[index].downloadUrl, {
          headers: { Range: `bytes=${first}-${last}`, 'Accept-Encoding': 'identity' },
          signal: AbortSignal.any([signal, stall.signal]),
        });
        status = response.status;
        const expected = `bytes ${first}-${last}/${part.size}`;
        const wholePart = sink && status === 200 && first === 0 && last === part.size - 1;
        if (!wholePart && (status !== 206 || response.headers.get('content-range') !== expected)) {
          retryAfter = retryDelay(response.headers.get('retry-after'), now());
          if (status === 429 || (status >= 500 && retryAfter)) {
            const time = now();
            const backoff = retryAfter || Math.min(60000, 5000 * 2 ** attempt);
            const until = time + backoff + Math.floor(Math.random() * 1000);
            deferredMs += Math.max(0, until - Math.max(time, blockedUntil));
            blockedUntil = Math.max(blockedUntil, until);
          }
          await response.body?.cancel();
          if (status === 429 && cooldown) await cooldown.publish(Math.max(1, blockedUntil - now()));
          throw Object.assign(Error('Invalid range response: ' + status), { status });
        }
        if (sink) {
          // Only advance after the destination accepted the bytes. Resume a
          // broken connection at that offset, even inside a multipart file.
          for await (const chunk of response.body) {
            resetTimeout();
            if (first + chunk.length > last + 1) throw Error('Oversized source response');
            try {
              await sink(chunk, part.startOffset + first);
            } catch (error) {
              throw Object.assign(error, { diskError: true });
            }
            first += chunk.length;
            bytes += chunk.length;
          }
          if (first !== last + 1) throw Error('Incomplete range');
          return part.startOffset + first;
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length !== last - first + 1) throw Error('Incomplete range');
        bytes += buffer.length;
        return buffer;
      } catch (error) {
        if (signal.aborted || first > last || error.diskError) throw error;
        // Resume at the first unwritten byte. Do not refresh URLs on 429.
        renew ||= Boolean(refresh && [401, 403, 404, 410].includes(status));
        const transient = !status || (sink && status === 200) || status === 206 || status === 408 || status === 429 || status >= 500;
        const retry = attempt < 6 && (renew || transient)
          && error.message !== 'Source changed during download';
        const throttled = status === 429 || (status >= 500 && retryAfter > 0);
        const wait = throttled ? Math.max(0, blockedUntil - now())
          : Math.max(retryAfter, 500 * 2 ** attempt + Math.floor(Math.random() * 500));
        console.warn(`[Range] part=${index} offset=${first} HTTP=${status ?? '-'} ${error.cause?.code || error.name} attempt=${attempt + 1}/7 retryAfterMs=${retryAfter} ${retry ? 'retry in ' + wait + 'ms' : 'stopped'}`);
        if (!retry) throw error;
        if (!throttled) await sleep(wait, undefined, { signal });
      } finally { clearTimeout(timeout); }
    }
  }

  return { read, get bytes() { return bytes; }, get deferredMs() { return deferredMs; } };
}

// Split a contiguous interval into a few long-lived streams. Requests only
// restart at a OneDrive part boundary, a stripe boundary or a failed read.
async function transfer(reader, start, end, connections, makeSink, unit = 1) {
  const controller = new AbortController();
  const count = Math.min(connections, Math.ceil((end - start) / unit));
  const boundary = i => Math.min(end, start + Math.ceil((end - start) * i / count / unit) * unit);
  const tasks = Array.from({ length: count }, async (_, i) => {
    let pos = boundary(i);
    const stop = boundary(i + 1);
    const sink = makeSink();
    while (pos < stop) {
      pos = await reader.read(pos, stop - 1, controller.signal, stop - pos, sink);
    }
  });
  try {
    await Promise.all(tasks);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(tasks);
    throw error;
  }
}

export async function downloadCopySource(source, destination, refresh, options = {}) {
  const reader = rangeReader(source, refresh, options);
  const size = source.totalBytes;
  const partial = destination + '.part';
  const file = await open(partial, 'w');
  let completed = 0;
  let reported = 0;
  async function write(block, start) {
    let written = 0;
    while (written < block.length) {
      const { bytesWritten } = await file.write(block, written, block.length - written, start + written);
      if (!bytesWritten) throw Error('Short disk write');
      written += bytesWritten;
    }
    completed += written;
    const percent = Math.floor(completed * 100 / size);
    if (percent >= reported + 5 || percent === 100) {
      reported = percent;
      console.log('[Copy download] ' + percent + '% (' + completed + '/' + size + ' bytes)');
    }
  }
  try {
    await transfer(reader, 0, size, size < initialBlock ? 2 : 4, () => write);
    if (completed !== size || (await file.stat()).size !== size) throw Error('Incomplete copy source');
    await file.close();
    await rename(partial, destination);
  } catch (error) {
    await file.close();
    await rm(partial, { force: true });
    throw error;
  }
}

// Ask the demuxer for packet positions rather than assuming constant bitrate.
// The verification pass below covers sparse audio, preroll and long GOPs.
async function sliceWindow(url, size, startSec, endSec) {
  if (!startSec && endSec == null) return null;
  async function position(seconds) {
    const { stdout } = await promisify(execFile)('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-read_intervals', seconds + '%+#1',
      '-show_entries', 'packet=pos', '-of', 'json', url,
    ]);
    const pos = Number(JSON.parse(stdout).packets?.[0]?.pos);
    if (!Number.isSafeInteger(pos) || pos < 0 || pos >= size) throw Error('Missing packet position');
    return Math.floor(pos / sequentialBlock) * sequentialBlock;
  }
  try {
    const start = startSec ? await position(startSec) : 0;
    const end = endSec == null ? size : Math.min(size, await position(endSec + 3) + sequentialBlock);
    return end > start ? { start, end } : null;
  } catch (error) {
    console.warn('[Encode] Index unavailable:', error.message);
    return null;
  }
}

export async function openRangeSource(source, refresh, options) {
  const reader = rangeReader(source, refresh, options);
  const size = source.totalBytes;
  const dir = options?.cacheDir;
  const cached = new Set();
  const loading = new Map();
  let sealed = false;
  let sourceError;
  if (dir) await mkdir(dir, { recursive: true });
  else await reader.read(0, 0, new AbortController().signal);

  // Cache aligned blocks, including the container index and keyframe preroll.
  // Preserve original byte offsets and timestamps without remuxing the slice.
  async function read(start, end, signal, blockSize) {
    if (!dir) return reader.read(start, end, signal, blockSize);
    const base = Math.floor(start / sequentialBlock) * sequentialBlock;
    const file = path.join(dir, String(base));
    const limit = Math.min(size, base + sequentialBlock);
    if (!cached.has(base)) {
      if (sealed) throw Error('Outside staged range');
      if (!loading.has(base)) {
        const load = async () => {
          const disk = await statfs(dir);
          if (disk.bavail * disk.bsize < limit - base + 1024 ** 3) {
            throw Error('Insufficient disk for encode input');
          }
          const chunks = [];
          for (let pos = base; pos < limit;) {
            const chunk = await reader.read(pos, limit - 1, signal, sequentialBlock);
            chunks.push(chunk);
            pos += chunk.length;
          }
          await writeFile(file, chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
          cached.add(base);
          if (cached.size % 32 === 0) console.log('[Encode download] MiB:', Math.round(reader.bytes / 1048576));
        };
        loading.set(base, load().finally(() => loading.delete(base)));
      }
      try { await loading.get(base); }
      catch (error) {
        if (!signal.aborted && error.name === 'AbortError') return read(start, end, signal, blockSize);
        throw error;
      }
    }
    return (await readFile(file)).subarray(start - base, end + 1 - base);
  }
  const server = http.createServer(async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    let start = Number(range?.[1] || 0);
    const end = Math.min(size - 1, Number(range?.[2] || size - 1));
    if ((req.headers.range && !range) || start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      return;
    }
    res.writeHead(range ? 206 : 200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    });
    const { signal } = controller;
    try {
      // Keep probes and seeks small. Reduce OneDrive requests for sustained reads.
      let blockSize = initialBlock;
      while (req.method !== 'HEAD' && start <= end && !signal.aborted) {
        const buffer = await read(start, end, signal, blockSize);
        blockSize = sequentialBlock;
        start += buffer.length;
        if (!res.write(buffer)) await once(res, 'drain', { signal });
      }
      res.end();
    } catch (error) {
      if (!signal.aborted && !sealed) {
        sourceError = error;
        console.warn('[Range]', error.message);
      }
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/source`;
  async function stageWindow(window, whole) {
    const { start, end } = window ?? { start: 0, end: size };
    const connections = window || whole ? options.connections ?? 4 : 4;
    await Promise.allSettled(loading.values());
    // Probe blocks already on disk need not be fetched again. Group each
    // remaining span into continuous requests, regardless of cache block size.
    const spans = [];
    let required = 0;
    for (let pos = start; pos < end; pos += sequentialBlock) {
      if (cached.has(pos)) continue;
      const stop = Math.min(pos + sequentialBlock, end);
      required += stop - pos;
      if (spans.at(-1)?.end === pos) spans.at(-1).end = stop;
      else spans.push({ start: pos, end: stop });
    }
    const disk = await statfs(dir);
    if (disk.bavail * disk.bsize < required + 1024 ** 3) throw Error('Insufficient disk for staged source');
    console.log('[Encode] Continuous download', { start, end, connections, required });
    let completed = 0;
    for (const span of spans) {
      await transfer(reader, span.start, span.end, connections, () => {
        const block = Buffer.allocUnsafe(sequentialBlock);
        return async (chunk, pos) => {
          let used = 0;
          while (used < chunk.length) {
            const offset = pos % sequentialBlock;
            const n = Math.min(chunk.length - used, sequentialBlock - offset);
            block.set(chunk.subarray(used, used + n), offset);
            pos += n;
            used += n;
            if (offset + n === sequentialBlock || pos === size) {
              const base = pos - offset - n;
              await writeFile(path.join(dir, String(base)), block.subarray(0, offset + n));
              cached.add(base);
              completed += offset + n;
              if (cached.size % 16 === 0 || completed === required) {
                console.log('[Encode download]', completed, '/', required, 'bytes');
              }
            }
          }
        };
      }, sequentialBlock);
    }
    if (completed !== required) throw Error('Incomplete staged source');
  }
  return {
    url,
    async stage({ startSec = 0, endSec } = {}) {
      if (!dir || sealed) throw Error('Invalid staging state');
      const window = await sliceWindow(url, size, startSec, endSec);
      if (sourceError) throw sourceError;
      await stageWindow(window, !startSec && endSec == null);
      if (cached.size === Math.ceil(size / sequentialBlock)) {
        sealed = true;
        return;
      }
      // Match the encoder input seek. Include decoder reorder/lookahead at
      // the end, but leave the actual output cut to the original encoder.
      await promisify(execFile)('ffmpeg', [
        '-nostdin', '-v', 'error', '-xerror',
        ...(startSec ? ['-ss', String(startSec)] : []),
        ...(endSec != null ? ['-t', String(endSec - startSec + 3)] : []),
        '-i', url, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-f', 'null', '-',
      ]);
      if (sourceError) throw sourceError;
      sealed = true;
      await Promise.allSettled(loading.values());
    },
    get sourceError() { return sourceError; },
    get bytes() { return reader.bytes; },
    get deferredMs() { return reader.deferredMs; },
    close() {
      server.close();
      server.closeAllConnections();
      return Promise.allSettled(loading.values());
    },
  };
}
