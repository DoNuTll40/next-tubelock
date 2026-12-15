import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { getCachedSubtitlePeaks, loadSubtitleOverview, loadSubtitlePeaks } from '../src/lib/subtitleAudio.mjs';

const route = await readFile(new URL('../src/app/api/videos/[id]/subtitle-audio/route.js', import.meta.url), 'utf8');
const body = route.replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const signedUrl = 'https://media.example.invalid/audio?secret=private';

function handler({ userId = 7, owner = 7, upstream } = {}) {
  const requests = [];
  const deps = {
    decodeVideoSlug: Number,
    accessError: status => new Response(null, { status }),
    getSessionUserId: async () => userId,
    isAdmin: id => id === 1,
    getDb: () => async (strings, id, admin, user) => {
      assert.match(strings.join('?'), /id = \? AND \(\? OR user_id = \?\)/);
      return admin || user === owner ? [{ id }] : [];
    },
    getGraphToken: async () => 'test-token',
    getUserDriveId: async () => 'test-drive',
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url !== signedUrl) {
        return Response.json({ size: 16, '@microsoft.graph.downloadUrl': signedUrl });
      }
      return upstream ?? new Response(new Uint8Array([11, 12, 13, 14]), {
        status: 206,
        headers: { 'Content-Range': 'bytes 12-15/16', 'Content-Length': '4', 'X-Secret': signedUrl },
      });
    },
  };
  const GET = compileFunction(`${body}\nreturn GET;`, Object.keys(deps))(...Object.values(deps));
  function read(range = 'bytes=12-99') {
    const request = new Request('https://app.example.invalid', { headers: { Range: range } });
    return GET(request, { params: Promise.resolve({ id: '952' }) });
  }
  return { read, requests };
}

test('only the owner and admins can read the audio and signed locations stay server-side', async () => {
  for (const userId of [null, 8]) {
    const { read, requests } = handler({ userId });
    assert.equal((await read()).status, userId == null ? 401 : 404);
    assert.equal(requests.length, 0);
  }
  for (const userId of [1, 7]) {
    const { read, requests } = handler({ userId });
    const res = await read();
    assert.equal(res.status, 206);
    assert.match(requests[0].url, /streams\/stream_vid_952\/audio\.mp3\?/);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token');
    assert.equal(requests[1].options.headers.Authorization, undefined);
    assert.equal(requests[1].options.headers.Range, 'bytes=12-15');
    assert.equal(res.headers.get('content-range'), 'bytes 12-15/16');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('x-secret'), null);
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [11, 12, 13, 14]);
  }
});

test('unbounded, invalid, and ignored byte ranges cannot cause full-track downloads', async () => {
  const { read, requests } = handler({ upstream: new Response('ignored range') });
  for (const range of ['', 'bytes=0-', 'bytes=2-1', 'bytes=0-1,2-3', 'bytes=0-2097152']) {
    assert.equal((await read(range)).status, 416);
  }
  assert.equal(requests.length, 0);
  assert.equal((await read('bytes=16-20')).status, 416);
  assert.equal((await read()).status, 502);
});

test('30 s windows align MP3 frames across seeks, cache peaks and honor cancellation', async t => {
  t.after(() => { delete globalThis.OfflineAudioContext; });
  const requests = [];
  // Match the worker's ID3, Info, and CBR frame sizes. Simulate a transient
  // 30.5 s into a track using the absolute frame index passed to Web Audio.
  for (const frameBytes of [144, 288]) {
    const rateByte = frameBytes === 144 ? 0x48 : 0x88;
    const offset = 45 + (frameBytes === 144 ? 180 : 288);
    const bytes = new Uint8Array(offset + 2000 * frameBytes);
    bytes.set([73, 68, 51, 4, 0, 0, 0, 0, 0, 35]);
    bytes.set([255, 243, rateByte === 0x48 ? 0x58 : 0x88, 192], 45);
    bytes.set([73, 110, 102, 111], 58);
    for (let i = offset; i < bytes.length; i += frameBytes) bytes.set([255, 243, rateByte, 196], i);
    const fetch = t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
      const [, start, end] = headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
      requests.push(start);
      return new Response(bytes.slice(start, end + 1), { status: 206 });
    });
    globalThis.OfflineAudioContext = class {
      async decodeAudioData(buffer) {
        assert.equal(new Uint8Array(buffer)[2], rateByte);
        const skip = requests.at(-1) ? (requests.at(-1) - offset) / frameBytes : 0;
        assert.ok(Number.isInteger(skip) && skip >= 0);
        const pcm = new Float32Array(buffer.byteLength / frameBytes * 576);
        pcm[30500 * 16 - skip * 576 + 1105] = -0.64;
        return { getChannelData: () => pcm };
      }
    };
    const view = { videoId: frameBytes, startMs: 30200, endMs: 32000, durationMs: 70000 };
    const result = await loadSubtitlePeaks(view);
    assert.equal(result.startMs, 30000);
    assert.equal(result.endMs, 60000);
    assert.equal(result.peaks.length, 15000);
    assert.equal(result.rms.length, 15000);
    assert.equal(result.peaks.findIndex(x => x > 0.6), 250);
    assert.ok(result.rms[250] > 0.1 && result.rms[250] < result.peaks[250]);
    await loadSubtitlePeaks({ ...view, startMs: 30400 });
    assert.equal(fetch.mock.callCount(), 2);
    await assert.rejects(loadSubtitlePeaks({ ...view, signal: AbortSignal.abort() }), { name: 'AbortError' });
    const opening = await loadSubtitlePeaks({ ...view, videoId: 'new' + frameBytes, startMs: 0, endMs: 16000 });
    assert.equal(opening.endMs, frameBytes === 144 ? 60000 : 30000);
    if (frameBytes === 144) assert.equal(opening.peaks.findIndex(x => x > 0.6), 15250);
    assert.equal(fetch.mock.callCount(), 3);
    fetch.mock.restore();
  }
});

// Encode the absolute frame number into the test frames. This catches drift
// when the overview slices one large range into multiple Web Audio buffers.
function simulateAudio(t, { durationMs, frameBytes, transients }) {
  const requests = [];
  const rateByte = frameBytes === 144 ? 0x48 : 0x88;
  const size = (Math.ceil(durationMs / 36) + 3) * frameBytes;
  t.mock.method(globalThis, 'fetch', async (_url, { headers, priority }) => {
    const [, start, end] = headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
    assert.ok(start < size && end - start + 1 <= 2 * 1024 * 1024);
    assert.equal(start % frameBytes, 0);
    requests.push({ start, end, priority });
    const data = new Uint8Array(Math.min(end + 1, size) - start);
    const view = new DataView(data.buffer);
    for (let i = 0; i + 8 <= data.length; i += frameBytes) {
      data.set([255, 243, rateByte, 196], i);
      view.setUint32(i + 4, (start + i) / frameBytes);
    }
    return new Response(data, { status: 206 });
  });
  globalThis.OfflineAudioContext = class {
    async decodeAudioData(buffer) {
      const startFrame = new DataView(buffer).getUint32(4);
      const samples = buffer.byteLength / frameBytes * 576;
      assert.ok(samples < 121 * 16_000);
      const pcm = new Float32Array(samples);
      for (const ms of transients) pcm[ms * 16 - startFrame * 576 + 1105] = 1;
      return { getChannelData: () => pcm };
    }
  };
  t.after(() => { delete globalThis.OfflineAudioContext; });
  return requests;
}

test('full 1:50:25 overview shares the visible range and supports cache-only pans', async t => {
  const durationMs = 6_625_000;
  const transients = [4_220, 30_500, 119_990, 120_030, 479_990, 480_020, 6_624_990];
  const requests = simulateAudio(t, { durationMs, frameBytes: 144, transients });
  const options = { videoId: 'long', durationMs };
  const frames = [];
  assert.equal(getCachedSubtitlePeaks({ ...options, startMs: 0, endMs: 10_000 }), null);
  await Promise.all([
    loadSubtitlePeaks({ ...options, startMs: 0, endMs: 16_000 }),
    loadSubtitleOverview({ ...options, onProgress: data => frames.push(data) }),
  ]);
  assert.equal(requests.filter(r => r.start === 0).length, 1);
  assert.ok(requests.length <= 16);
  assert.ok(requests.slice(1).every(r => r.priority === 'low'));
  assert.ok(frames[0].progress > 0 && frames[0].progress < 1);
  assert.equal(frames[0].peaks.at(-1), 0);
  const final = frames.at(-1);
  assert.equal(final.endMs, durationMs);
  assert.equal(final.progress, 1);
  assert.equal(final.peaks.length, durationMs / 100);
  for (const ms of transients) assert.equal(final.peaks[Math.floor(ms / 100)], 1);
  assert.equal(final.peaks[90], 0);

  const pan = { ...options, startMs: 479_000, endMs: 490_000 };
  const cached = getCachedSubtitlePeaks(pan);
  assert.equal(cached.peaks[(480_020 - cached.startMs) / 2], 1);
  assert.equal(getCachedSubtitlePeaks({ ...pan, startMs: 480_010 }), cached);
  const count = requests.length;
  await loadSubtitlePeaks(pan);
  await loadSubtitleOverview({ ...options, onProgress: snapshot => assert.equal(snapshot.progress, 1) });
  assert.equal(requests.length, count);
});

test('stopping the overview scan preserves complete chunks for a 64 kbps resume', async t => {
  const durationMs = 500_000;
  const requests = simulateAudio(t, { durationMs, frameBytes: 288, transients: [355_500] });
  const options = { videoId: 'legacy', durationMs };
  const controller = new AbortController();
  await assert.rejects(loadSubtitleOverview({
    ...options, signal: controller.signal, onProgress: () => controller.abort(),
  }), { name: 'AbortError' });
  assert.equal(requests.length, 1);

  let result;
  await loadSubtitleOverview({ ...options, onProgress: snapshot => { result = snapshot; } });
  assert.equal(requests.filter(r => r.start === 0).length, 1);
  assert.equal(result.peaks[3555], 1);
  assert.equal(result.progress, 1);
});
