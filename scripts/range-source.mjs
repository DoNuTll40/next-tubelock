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

  async function read(start, end, signal, blockSize = initialBlock) {
    const index = parts.findIndex(p => start >= p.startOffset && start < p.startOffset + p.size);
    const part = parts[index];
    const first = start - part.startOffset;
    const last = Math.min(end - part.startOffset, part.size - 1, first + blockSize - 1);
    let renew = false;
    for (let attempt = 0; ; attempt++) {
      await waitForSource(signal);
      signal.throwIfAborted();
      let status;
      let retryAfter = 0;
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
        const response = await fetch(parts[index].downloadUrl, {
          headers: { Range: `bytes=${first}-${last}`, 'Accept-Encoding': 'identity' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        });
        status = response.status;
        const expected = `bytes ${first}-${last}/${part.size}`;
        if (response.status !== 206 || response.headers.get('content-range') !== expected) {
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
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length !== last - first + 1) throw Error('Incomplete range');
        bytes += buffer.length;
        return buffer;
      } catch (error) {
        if (signal.aborted) throw error;
        // Retry only this buffer. Avoid more Graph calls during throttling.
        renew ||= Boolean(refresh && [401, 403, 404, 410].includes(status));
        const transient = !status || status === 206 || status === 408 || status === 429 || status >= 500;
        const retry = attempt < 6 && (renew || transient)
          && error.message !== 'Source changed during download';
        const throttled = status === 429 || (status >= 500 && retryAfter > 0);
        const wait = throttled ? Math.max(0, blockedUntil - now())
          : Math.max(retryAfter, 500 * 2 ** attempt + Math.floor(Math.random() * 500));
        console.warn(`[Range] part=${index} offset=${first} HTTP=${status ?? '-'} ${error.cause?.code || error.name} attempt=${attempt + 1}/7 retryAfterMs=${retryAfter} ${retry ? 'retry in ' + wait + 'ms' : 'stopped'}`);
        if (!retry) throw error;
        if (!throttled) await sleep(wait, undefined, { signal });
      }
    }
  }

  return { read, get bytes() { return bytes; }, get deferredMs() { return deferredMs; } };
}

// Copy consumes the whole source. Two bounded readers share the same
// Retry-After deadline and write disjoint offsets, regardless of part count.
export async function downloadCopySource(source, destination, refresh, options = {}) {
  const reader = rangeReader(source, refresh, options);
  const size = source.totalBytes;
  const partial = destination + '.part';
  const file = await open(partial, 'w');
  const controller = new AbortController();
  let completed = 0;
  let reported = 0;
  async function transfer(start, end) {
    while (start < end) {
      const block = await reader.read(start, end - 1, controller.signal, sequentialBlock);
      let written = 0;
      while (written < block.length) {
        const { bytesWritten } = await file.write(block, written, block.length - written, start + written);
        if (!bytesWritten) throw Error('Short disk write');
        written += bytesWritten;
      }
      start += written;
      completed += written;
      const percent = Math.floor(completed * 100 / size);
      if (percent >= reported + 5 || percent === 100) {
        reported = percent;
        console.log('[Copy download] ' + percent + '% (' + completed + '/' + size + ' bytes)');
      }
    }
  }
  const mid = Math.ceil(size / 2);
  const tasks = [transfer(0, mid), transfer(mid, size)];
  try {
    await Promise.all(tasks);
    if (completed !== size || (await file.stat()).size !== size) throw Error('Incomplete copy source');
    await file.close();
    await rename(partial, destination);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(tasks);
    await file.close();
    await rm(partial, { force: true });
    throw error;
  }
}

export async function openRangeSource(source, refresh, options) {
  const reader = rangeReader(source, refresh, options);
  const size = source.totalBytes;
  const dir = options?.cacheDir;
  const cached = new Set();
  const loading = new Map();
  let sealed = false;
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
      if (!signal.aborted && !sealed) console.warn('[Range]', error.message);
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/source`;
  return {
    url,
    async stage({ startSec = 0, endSec } = {}) {
      if (!dir || sealed) throw Error('Invalid staging state');
      // Match the encoder input seek. Include decoder reorder/lookahead at
      // the end, but leave the actual output cut to the original encoder.
      await promisify(execFile)('ffmpeg', [
        '-nostdin', '-v', 'error', '-xerror',
        ...(startSec ? ['-ss', String(startSec)] : []),
        ...(endSec != null ? ['-t', String(endSec - startSec + 3)] : []),
        '-i', url, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-f', 'null', '-',
      ]);
      sealed = true;
      await Promise.allSettled(loading.values());
    },
    get bytes() { return reader.bytes; },
    get deferredMs() { return reader.deferredMs; },
    close() {
      server.close();
      server.closeAllConnections();
      return Promise.allSettled(loading.values());
    },
  };
}
