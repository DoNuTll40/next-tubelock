import http from 'node:http';
import { open, rename, rm } from 'node:fs/promises';
import { once } from 'node:events';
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
          headers: {
            'Accept-Encoding': 'identity',
            ...(sink && first === 0 && last === part.size - 1 ? {} : { Range: `bytes=${first}-${last}` }),
          },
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
            process.send?.({ retryAt: blockedUntil });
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

// Stream each original part directly to its final offset. Limit concurrency
// independently of the upload part count. Only interrupted parts need Range.
async function transfer(reader, source, write) {
  const parts = source.isMultipart ? source.parts : [{ startOffset: 0, size: source.totalBytes }];
  let expected = 0;
  for (const part of parts) {
    if (part.startOffset !== expected || !Number.isSafeInteger(part.size) || part.size <= 0) {
      throw Error('Invalid source part layout');
    }
    expected += part.size;
  }
  if (expected !== source.totalBytes) throw Error('Incomplete source part layout');
  const controller = new AbortController();
  let next = 0;
  const tasks = Array.from({ length: Math.min(4, parts.length) }, async () => {
    while (next < parts.length) {
      const { startOffset, size } = parts[next++];
      await reader.read(startOffset, startOffset + size - 1, controller.signal, size, write);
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

export async function downloadFullSource(source, destination, refresh, options = {}) {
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
      console.log('[Full download] ' + percent + '% (' + completed + '/' + size + ' bytes)');
    }
  }
  try {
    await transfer(reader, source, write);
    if (completed !== size || (await file.stat()).size !== size) throw Error('Incomplete source download');
    await file.close();
    await rename(partial, destination);
  } catch (error) {
    await file.close();
    await rm(partial, { force: true });
    throw error;
  }
}

// Planning only. Encoders and stream copy always receive a local file.
export async function openRangeSource(source, refresh, options) {
  const reader = rangeReader(source, refresh, options);
  const size = source.totalBytes;
  await reader.read(0, 0, new AbortController().signal);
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
        const buffer = await reader.read(start, end, signal, blockSize);
        blockSize = sequentialBlock;
        start += buffer.length;
        if (!res.write(buffer)) await once(res, 'drain', { signal });
      }
      res.end();
    } catch (error) {
      if (!signal.aborted) console.warn('[Range]', error.message);
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/source`;
  return {
    url,
    get bytes() { return reader.bytes; },
    get deferredMs() { return reader.deferredMs; },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
