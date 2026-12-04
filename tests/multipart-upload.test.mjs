import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  formatDetailedBytes,
  formatThaiDurationClock,
  resolveUploadChunkBytes,
} from '../src/lib/uploader.js';
import {
  downloadRawSourceFromOneDrive,
  locateRawSourceOnOneDrive,
} from '../scripts/worker-utils.js';

const GRAPH_ALIGN = 327680; // 320 KiB
const GRAPH_MAX_FRAGMENT = 60 * 1024 * 1024; // 60 MiB strict Graph limit

test('resolveUploadChunkBytes always produces Graph-aligned chunks strictly below 60 MiB', () => {
  for (const mb of [10, 20, 50, 59, 80]) {
    const bytes = resolveUploadChunkBytes(mb);
    assert.equal(bytes % GRAPH_ALIGN, 0, `chunk size ${mb}MB must be multiple of 320 KiB`);
    assert.ok(bytes > 0 && bytes < GRAPH_MAX_FRAGMENT, `chunk size ${mb}MB must be < 60 MiB`);
  }
  assert.ok(resolveUploadChunkBytes(59) > resolveUploadChunkBytes(50));
});

test('formatDetailedBytes and formatThaiDurationClock produce precise human-readable telemetry', () => {
  const GIB = 1024 ** 3;
  assert.equal(formatDetailedBytes(Math.round(2.74 * GIB)), '2.74 GB');
  assert.equal(formatDetailedBytes(Math.round(15.02 * GIB)), '15.02 GB');
  assert.equal(formatDetailedBytes(650 * 1024 * 1024), '650.0 MB');
  assert.equal(formatThaiDurationClock(0), '< 1 วิ');
  assert.equal(formatThaiDurationClock(42), '42 วิ');
  assert.equal(formatThaiDurationClock(318), '5 น. 18 วิ');
  assert.equal(formatThaiDurationClock(4320), '1 ชม. 12 น.');
});

test('locateRawSourceOnOneDrive + downloadRawSourceFromOneDrive reassemble 4 parallel parts byte-for-byte', async () => {
  // Build a deterministic 256 KiB random binary payload split into 4 unequal parts
  const original = crypto.randomBytes(256 * 1024 + 137);
  const splits = [
    original.subarray(0, 64 * 1024),
    original.subarray(64 * 1024, 128 * 1024),
    original.subarray(128 * 1024, 192 * 1024),
    original.subarray(192 * 1024),
  ];

  // Deliberately return children out of order from mock Graph API to verify numeric sorting
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/root:/raw/sample.mp4?select=')) {
      return new Response(JSON.stringify({ id: 'folder-1', name: 'sample.mp4', folder: { childCount: 4 }, size: original.length }), { status: 200 });
    }
    if (u.includes('/root:/raw/sample.mp4:/children')) {
      assert.equal(u.includes('$select='), false, '/children must not pass $select because SharePoint strips @microsoft.graph.downloadUrl');
      const children = [2, 0, 3, 1].map((idx) => ({
        id: `p-${idx}`,
        name: `part_${String(idx).padStart(2, '0')}.bin`,
        size: splits[idx].length,
        file: {},
        '@microsoft.graph.downloadUrl': `https://mock.onedrive.invalid/part/${idx}`,
      }));
      return new Response(JSON.stringify({ value: children }), { status: 200 });
    }
    const partMatch = u.match(/\/part\/(\d+)$/);
    if (partMatch) {
      const idx = Number(partMatch[1]);
      const buf = splits[idx];
      // Stream in staggered micro-chunks with jitter to exercise concurrent pwrite offsets
      const stream = new ReadableStream({
        async start(controller) {
          const step = 16384;
          for (let pos = 0; pos < buf.length; pos += step) {
            await new Promise((r) => setTimeout(r, (3 - idx) * 2));
            controller.enqueue(buf.subarray(pos, Math.min(buf.length, pos + step)));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-length': String(buf.length) } });
    }
    return new Response('not found', { status: 404 });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tubelock-multipart-'));
  const destPath = path.join(tmpDir, 'reassembled.mp4');

  try {
    const located = await locateRawSourceOnOneDrive('mock-token', 'drive-1', 'sample.mp4');
    assert.equal(located.isMultipart, true);
    assert.equal(located.parts.length, 4);
    assert.equal(located.totalBytes, original.length);
    assert.deepEqual(located.parts.map((p) => p.index), [0, 1, 2, 3]);

    const result = await downloadRawSourceFromOneDrive(located, destPath, {
      label: 'sample.mp4',
      retries: 1,
    });
    assert.equal(result.bytes, original.length);

    const written = await fs.readFile(destPath);
    assert.equal(Buffer.compare(written, original), 0, 'Reassembled file must be byte-for-byte identical');
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('locateRawSourceOnOneDrive falls back to per-item GET when /children omits downloadUrl', async () => {
  const originalFetch = globalThis.fetch;
  const fallbackHits = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/root:/raw/fallback.mp4?select=')) {
      return new Response(JSON.stringify({ id: 'folder-fb', name: 'fallback.mp4', folder: { childCount: 2 }, size: 2048 }), { status: 200 });
    }
    if (u.includes('/root:/raw/fallback.mp4:/children')) {
      return new Response(JSON.stringify({
        value: [
          { id: 'item-0', name: 'part_00.bin', size: 1024, file: {} },
          { id: 'item-1', name: 'part_01.bin', size: 1024, file: {} },
        ],
      }), { status: 200 });
    }
    const itemMatch = u.match(/\/items\/(item-\d+)\?select=/);
    if (itemMatch) {
      fallbackHits.push(itemMatch[1]);
      return new Response(JSON.stringify({
        id: itemMatch[1],
        '@microsoft.graph.downloadUrl': `https://mock.onedrive.invalid/fallback/${itemMatch[1]}`,
      }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  try {
    const located = await locateRawSourceOnOneDrive('mock-token', 'drive-1', 'fallback.mp4');
    assert.equal(located.isMultipart, true);
    assert.equal(located.totalBytes, 2048);
    assert.deepEqual(fallbackHits.sort(), ['item-0', 'item-1']);
    assert.equal(located.parts[0].downloadUrl, 'https://mock.onedrive.invalid/fallback/item-0');
    assert.equal(located.parts[1].downloadUrl, 'https://mock.onedrive.invalid/fallback/item-1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
