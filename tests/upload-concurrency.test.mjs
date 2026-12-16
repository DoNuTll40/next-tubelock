import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadPolicy, retryDelay, MAX_LANES, MANUAL_LANES } from '../src/lib/uploadConcurrency.mjs';
import { uploadFileParallelToOneDrive } from '../src/lib/uploader.js';

test('new uploads support manual lanes up to six', () => {
  assert.deepEqual(MANUAL_LANES, [1, 2, 4, 6]);
  assert.equal(MAX_LANES, 6);
});

const MB = 1024 ** 2;
test('Auto probes higher limits, backs off on plateau and honors throttling', () => {
  const policy = uploadPolicy(16, true, 50);
  assert.equal(policy.limit, 6);
  policy.sample(9900, 99 * MB, 16);
  assert.equal(policy.limit, 6);
  policy.sample(10000, 100 * MB, 16);
  assert.equal(policy.limit, 8);
  policy.sample(20000, 300 * MB, 16);
  assert.equal(policy.chunkMB, 20);
  assert.equal(policy.limit, 12);
  policy.sample(30000, 910 * MB, 16);
  assert.equal(policy.limit, 16);
  assert.equal(policy.chunkMB, 50);
  policy.sample(40000, 1520 * MB, 16);
  assert.equal(policy.limit, 12);
  policy.throttle(41000, 5000);
  policy.sample(51000, 1700 * MB, 16);
  assert.equal(policy.limit, 8);
  assert.equal(policy.chunkMB, 10);
  assert.equal(retryDelay('15'), 15000);
  assert.equal(retryDelay(new Date(25000).toUTCString(), 5000), 20000);
  assert.equal(uploadPolicy(3, true, 50).limit, 3);
});

function fixture(t, count, throttle = false) {
  const size = 21 * MB + 13;
  const parts = Array.from({ length: count }, (_, index) => ({
    index, size, startByte: index * size, uploadUrl: String(index),
  }));
  const file = { size: size * count, slice: (start, end) => ({ start, end }) };
  const offsets = parts.map(() => 0);
  const pending = new Set();
  const original = globalThis.XMLHttpRequest;
  t.after(() => { globalThis.XMLHttpRequest = original; });
  let peak = 0;
  let retryAt = 0;
  globalThis.XMLHttpRequest = class {
    upload = {};
    open(method, url) { this.index = Number(url); }
    setRequestHeader(key, value) { this.range = value; }
    getResponseHeader() { return '1'; }
    send({ start, end }) {
      const i = this.index;
      assert.ok(!pending.has(i));
      assert.ok(Date.now() >= retryAt);
      assert.equal(start, i * size + offsets[i]);
      assert.equal(this.range, 'bytes ' + offsets[i] + '-' + (end - i * size - 1) + '/' + size);
      pending.add(i);
      peak = Math.max(peak, pending.size);
      setImmediate(() => {
        pending.delete(i);
        if (throttle) {
          throttle = false;
          this.status = 429;
          retryAt = Date.now() + 1000;
        } else {
          offsets[i] += end - start;
          this.status = offsets[i] === size ? 201 : 202;
        }
        this.onload();
      });
    }
  };
  return { file, parts, offsets, peak: () => peak };
}

test('manual settings use fixed concurrency and preserve exact byte ranges', async t => {
  for (const count of MANUAL_LANES) {
    await t.test(String(count), async sub => {
      const f = fixture(sub, count);
      await uploadFileParallelToOneDrive(f.file, f.parts, { chunkSizeMB: 10 });
      assert.equal(f.peak(), count);
      assert.deepEqual(f.offsets, f.parts.map(p => p.size));
    });
  }
});

test('Auto pauses queued PUTs on 429 and resumes without missing parts', async t => {
  const f = fixture(t, 16, true);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  let final;
  await uploadFileParallelToOneDrive(f.file, f.parts, { auto: true, onProgress: s => { final = s; } });
  assert.equal(f.peak(), 6);
  assert.equal(final.parallelLanes, 4);
  assert.equal(final.percent, 100);
  assert.deepEqual(f.offsets, f.parts.map(p => p.size));
});

test('cancellation stops queued parts', async t => {
  const f = fixture(t, 16);
  let cancelled = false;
  await assert.rejects(uploadFileParallelToOneDrive(f.file, f.parts, {
    auto: true, isAborted: () => cancelled,
    onProgress: s => { if (s.completedChunks) cancelled = true; },
  }), /UPLOAD_CANCELLED/);
  assert.ok(f.offsets.slice(6).every(bytes => bytes === 0));
});
