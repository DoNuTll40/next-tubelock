import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// Present the concatenated OneDrive parts as one seekable file. FFmpeg
// translates timestamps into byte offsets using the container index.
export async function openRangeSource(source, refresh) {
  const size = source.totalBytes;
  if (!Number.isSafeInteger(size) || size <= 0) throw Error('Unknown source size');
  const partsOf = s => s.isMultipart ? s.parts : [{ ...s, startOffset: 0, size: s.totalBytes }];
  let parts = partsOf(source);
  let bytes = 0;

  async function read(start, end, signal) {
    const index = parts.findIndex(p => start >= p.startOffset && start < p.startOffset + p.size);
    const part = parts[index];
    const first = start - part.startOffset;
    const last = Math.min(end - part.startOffset, part.size - 1, first + 4 * 1024 ** 2 - 1);
    let renew = false;
    for (let attempt = 0; ; attempt++) {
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
          const header = response.headers.get('retry-after');
          if (header) retryAfter = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now() || 0;
          await response.body?.cancel();
          throw Error('Invalid range response: ' + response.status);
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
        const retry = attempt < 6 && retryAfter <= 120000 && (renew || transient)
          && error.message !== 'Source changed during download';
        const wait = Math.max(retryAfter, 500 * 2 ** attempt + Math.floor(Math.random() * 500));
        console.warn(`[Range] part=${index} offset=${first} HTTP=${status ?? '-'} ${error.cause?.code || error.name} attempt=${attempt + 1} ${retry ? 'retry in ' + wait + 'ms' : 'stopped'}`);
        if (!retry) throw error;
        await delay(wait, undefined, { signal });
      }
    }
  }

  await read(0, 0, new AbortController().signal);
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
      while (req.method !== 'HEAD' && start <= end && !signal.aborted) {
        const buffer = await read(start, end, signal);
        start += buffer.length;
        if (!res.write(buffer)) await once(res, 'drain', { signal });
      }
      res.end();
    } catch {
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}/source`,
    get bytes() { return bytes; },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
