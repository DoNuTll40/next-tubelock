import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import { createUploadLimiter, DIRECT_UPLOAD_LIMIT, retryAfterMs } from '../scripts/upload-limiter.mjs';

const worker = readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
const functions = ['fetchWithRetry', 'uploadFileToOneDrive'].map(name =>
  worker.match(new RegExp('^async function ' + name + '\\([^]*?^\\}', 'm'))[0]).join('\n');
function upload(deps) {
  return compileFunction(functions + '\nreturn uploadFileToOneDrive', Object.keys(deps))(...Object.values(deps));
}

const throttled = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });
const ok = new Response(null);
async function peak(limiter, count) {
  let active = 0, max = 0;
  await Promise.all(Array.from({ length: count }, () => limiter.run(async () => {
    max = Math.max(max, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return ok;
  }, 2000)));
  return max;
}

test('Copy and Encode reduce concurrency per cooldown and recover gradually', async () => {
  for (const copy of [true, false]) {
    let time = 0;
    const limiter = createUploadLimiter(copy, {
      now: () => time, sleep: async ms => { time += ms; }, log() {},
    });
    assert.equal(await peak(limiter, 12), copy ? 6 : 2);
    await Promise.all([4, 7].map(seconds => limiter.run(async () => throttled(seconds), 2000)));
    assert.equal(await peak(limiter, 9), copy ? 3 : 1);
    assert.equal(time, 7000);
    await limiter.run(async () => throttled(5), 2000);
    assert.equal(await peak(limiter, 30), 1);
    assert.equal(time, 12000);
    assert.equal(await peak(limiter, 6), 2);
  }
  assert.equal(retryAfterMs(throttled(new Date(15000).toUTCString()), 5000), 10000);
});

test('64 MiB goes direct, larger sessions and every chunk respect the same limiter', async () => {
  for (const size of [11 * 1024 ** 2, 64 * 1024 ** 2, 64 * 1024 ** 2 + 1]) {
    const requests = [];
    let gated = 0;
    const uploadLimiter = { run: send => { gated++; return send(); } };
    const send = upload({
      DIRECT_UPLOAD_LIMIT, retryAfterMs, getGraphToken: async () => 'test',
      fs: { promises: {
        stat: async () => ({ size }), readFile: async () => Buffer.from('test'),
        open: async () => ({ read: async (_, __, bytesRead) => ({ bytesRead }), close: async () => {} }),
      } },
      fetch: async (url, options) => {
        assert.ok(!('uploadLimiter' in options));
        requests.push(url);
        if (url.endsWith('createUploadSession')) return Response.json({ uploadUrl: 'session' });
        if (url === 'session' && !options.headers['Content-Range'].endsWith('-' + (size - 1) + '/' + size))
          return new Response(null, { status: 202 });
        return Response.json({ id: 'done' });
      },
    });
    assert.equal((await send('d', 'f', 'video.m4s', 'mock', { uploadLimiter })).id, 'done');
    assert.equal(gated, requests.length);
    if (size <= 64 * 1024 ** 2) {
      assert.equal(requests.length, 1);
      assert.ok(requests[0].endsWith('/content'));
    } else {
      assert.ok(requests[0].endsWith('/createUploadSession'));
      assert.deepEqual(requests.slice(1), Array(7).fill('session'));
    }
  }
});

test('retry after 429 reuses direct PUT bytes and honors the provider delay', async () => {
  let time = 0;
  const payload = Buffer.from('segment');
  const attempts = [];
  const uploadLimiter = createUploadLimiter(true, {
    now: () => time, sleep: async ms => { time += ms; }, log() {},
  });
  const send = upload({
    DIRECT_UPLOAD_LIMIT, retryAfterMs, getGraphToken: async () => 'test',
    console: { warn() {} },
    fs: { promises: { stat: async () => ({ size: payload.length }), readFile: async () => payload } },
    setTimeout: (resolve, ms) => { time += ms; resolve(); },
    fetch: async (_, options) => {
      attempts.push([time, options.body]);
      return attempts.length === 1 ? throttled(12) : Response.json({ id: 'done' });
    },
  });
  await send('d', 'f', 'video.ts', 'mock', { uploadLimiter });
  assert.deepEqual(attempts, [[0, payload], [12000, payload]]);
  assert.equal(await peak(uploadLimiter, 6), 3);
});
