import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { driveCooldown } from '../scripts/drive-cooldown.mjs';
import { downloadFullSource, openRangeSource } from '../scripts/range-source.mjs';
import { copyTier, copyHlsArgs, checkCopyPlaylist } from '../scripts/copy-hls.mjs';
import { computeLaneShardPlan, parseHlsShardManifest, mergeHlsShardManifests } from '../src/lib/uhdShards.mjs';

test('inclusive native AVC and HEVC thresholds, no upper cap or lower-tier copy', () => {
  for (const [width, height, mbps, hevcMbps] of [
    [1280, 720, 5, 3],
    [1920, 1080, 10, 6],
    [2560, 1440, 15, 10],
    [3840, 2160, 20, 12],
  ]) {
    const v = { width, height, codec_name: 'h264', pix_fmt: 'yuv420p', profile: 'High' };
    assert.equal(copyTier(v, mbps * 1e6 - 1), null);
    assert.equal(copyTier(v, mbps * 1e6), height);
    assert.equal(copyTier(v, 100e6), height);
    const hevc = { ...v, codec_name: 'hevc', profile: 'Main 10', pix_fmt: 'yuv420p10le' };
    assert.equal(copyTier(v, hevcMbps * 1e6), null);
    for (const track of [hevc, { ...hevc, profile: 'Main', pix_fmt: 'yuv420p' }]) {
      assert.equal(copyTier(track, hevcMbps * 1e6 - 1), null);
      assert.equal(copyTier(track, hevcMbps * 1e6), height);
      assert.equal(copyTier(track, 100e6), height);
    }
    assert.equal(copyTier({ ...hevc, pix_fmt: 'yuv444p' }, 100e6), null);
  }
  const plan = durationSec => computeLaneShardPlan({ lane: 'hd', durationSec });
  assert.equal(plan(15).shardCount, 1);
  assert.equal(plan(14435).shardCount, 2);
});

async function fixture(t, bytes, delays = ['1']) {
  const cut = Math.floor(bytes.length / 2);
  const data = [bytes.subarray(0, cut), bytes.subarray(cut)];
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push([req.url, req.headers.range]);
    if (req.url === '/busy') {
      if (delays.length) {
        const after = delays.shift();
        return res.writeHead(429, after ? { 'Retry-After': after } : {}).end();
      }
      req.url = '/1';
    }
    if (req.url === '/expired') return res.writeHead(403).end();
    if (req.url === '/ignored') return res.writeHead(200).end();
    const part = data[Number(req.url.slice(1))];
    if (!req.headers.range) return res.writeHead(200).end(part);
    const [, a, b] = req.headers.range.match(/bytes=(\d+)-(\d+)/);
    res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${part.length}` });
    res.end(part.subarray(+a, +b + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  return { base, requests, source: { isMultipart: true, totalBytes: bytes.length, parts: data.map((p, id) => ({
    id, size: p.length, startOffset: id ? cut : 0, downloadUrl: base + id,
  })) } };
}

function clock() {
  let time = Date.UTC(2026, 0, 1);
  const waits = [];
  return {
    waits,
    now: () => time,
    sleep: async ms => { waits.push(ms); time += ms; },
  };
}

test('long 429 on attempts 1 and 2 keeps the multipart stream open at the exact offset', async t => {
  const timer = clock();
  const until = new Date(timer.now() + 400000).toUTCString();
  const { source, requests, base } = await fixture(t, Buffer.from('0123456789'), ['129', until]);
  source.parts[1].downloadUrl = base + 'busy';
  const reader = await openRangeSource(source, null, timer);
  t.after(() => reader.close());
  const res = await fetch(reader.url, { headers: { Range: 'bytes=3-8' } });
  assert.equal(await res.text(), '345678');
  assert.equal(reader.bytes, 7); // one probe byte and six requested, no duplicates
  assert.equal(timer.waits.length, 2);
  assert.ok(timer.waits[0] >= 129000);
  assert.ok(reader.deferredMs >= 400000);
  assert.deepEqual(requests, [
    ['/0', 'bytes=0-0'], ['/0', 'bytes=3-4'],
    ['/busy', 'bytes=0-3'], ['/busy', 'bytes=0-3'], ['/busy', 'bytes=0-3'],
  ]);
});

test('missing Retry-After backs off and a persistently throttled probe fails explicitly', async t => {
  const timer = clock();
  const { source, requests, base } = await fixture(t, Buffer.from('0123456789'), Array(7).fill(null));
  source.parts[0].downloadUrl = base + 'busy';
  await assert.rejects(openRangeSource(source, null, timer), { status: 429 });
  assert.equal(requests.length, 7);
  assert.equal(timer.waits.length, 6);
  assert.ok(timer.waits[0] >= 5000 && timer.waits[1] >= 10000);
});

test('sustained range reads reduce request count without overreading the requested end', async t => {
  const mb = 1024 ** 2;
  const { source, requests } = await fixture(t, Buffer.alloc(44 * mb, 42));
  const reader = await openRangeSource(source);
  t.after(() => reader.close());
  const res = await fetch(reader.url, { headers: { Range: 'bytes=100-' + (21 * mb + 99) } });
  assert.equal((await res.arrayBuffer()).byteLength, 21 * mb);
  assert.deepEqual(requests.slice(1), [
    ['/0', 'bytes=100-' + (4 * mb + 99)],
    ['/0', 'bytes=' + (4 * mb + 100) + '-' + (20 * mb + 99)],
    ['/0', 'bytes=' + (20 * mb + 100) + '-' + (21 * mb + 99)],
  ]);
});

test('resume at the same byte after throttling without calling Graph', async t => {
  const { base, source } = await fixture(t, Buffer.from('0123456789'));
  source.parts[1].downloadUrl = base + 'busy';
  let refreshes = 0;
  const reader = await openRangeSource(source, async () => { refreshes++; return source; });
  t.after(() => reader.close());
  const start = Date.now();
  const res = await fetch(reader.url, { headers: { Range: 'bytes=3-8' } });
  assert.equal(await res.text(), '345678');
  assert.ok(Date.now() - start >= 990);
  assert.equal(refreshes, 0);
});

test('reject ignored ranges, refresh expired URL and read across parts', async t => {
  const { base, source } = await fixture(t, Buffer.from('0123456789'));
  await assert.rejects(openRangeSource({ totalBytes: 10, downloadUrl: base + 'ignored' }), /200/);
  const expired = structuredClone(source);
  expired.parts[1].downloadUrl = base + 'expired';
  const reader = await openRangeSource(expired, async () => source);
  t.after(() => reader.close());
  const res = await fetch(reader.url, { headers: { Range: 'bytes=3-6' } });
  assert.equal(res.status, 206);
  assert.equal(await res.text(), '3456');
  assert.equal(reader.bytes, 5);
});

test('FFmpeg copies AVC and seeks two HLS shards over multipart HTTP', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'range-hls-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = args => promisify(execFile)('ffmpeg', ['-v','error', ...args], { cwd });
  await run(['-f','lavfi','-i','testsrc2=s=320x180:r=24:d=20','-f','lavfi','-i','sine=d=20',
    '-c:v','libx264','-preset','veryfast','-g','48','-c:a','aac','input.mp4']);
  const { source } = await fixture(t, fs.readFileSync(path.join(cwd, 'input.mp4')));
  const reader = await openRangeSource(source);
  t.after(() => reader.close());
  await run(copyHlsArgs(reader.url, ['-c:a','aac'], 'copy_', 'copy.m3u8'));
  assert.ok(checkCopyPlaylist(cwd, 'copy.m3u8', 20) > 0);
  const manifests = [];
  for (const { index, startSec, endSec } of computeLaneShardPlan({ lane: 'hd', durationSec: 20 }).shards) {
    const playlist = 's' + index + '.m3u8';
    await run(['-ss', String(startSec), '-i', reader.url, '-t', String((endSec ?? 20) - startSec),
      '-c:v','libx264','-g','48','-c:a','aac','-f','hls','-hls_time','4','-hls_playlist_type','vod',playlist]);
    manifests.push(parseHlsShardManifest(fs.readFileSync(path.join(cwd, playlist), 'utf8'),
      { shardIndex: index, shardCount: 2, qualityName: '720p' }));
  }
  const merged = mergeHlsShardManifests(manifests);
  assert.ok(Math.abs(merged.totalDurationSec - 20) < 0.1);
  fs.writeFileSync(path.join(cwd, 'merged.m3u8'), merged.playlistText);
  for (const file of ['copy.m3u8', 'merged.m3u8']) {
    const { stdout } = await run(['-i',file,'-map','0:v','-map','0:a','-progress','pipe:1','-f','null','-']);
    assert.match(stdout, /frame=480\b/);
  }
});

test('disk copy retries only the throttled range and publishes only a complete file', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dest = path.join(dir, 'source.mp4');
  const bytes = Buffer.from('0123456789');
  const timer = clock();
  const delays = ['15'];
  const { base, source, requests } = await fixture(t, bytes, delays);
  source.parts[1].downloadUrl = base + 'busy';
  await downloadFullSource(source, dest, null, timer);
  assert.deepEqual(fs.readFileSync(dest), bytes);
  assert.ok(timer.waits[0] >= 15000);
  assert.equal(requests.filter(([url]) => url === '/0').length, 1);
  assert.deepEqual(requests.filter(([url]) => url === '/busy'), Array(2).fill(['/busy', undefined]));
  delays.push(...Array(7).fill('15'));
  await assert.rejects(downloadFullSource(source, dest + '2', null, timer), /429/);
  assert.deepEqual(fs.readdirSync(dir), ['source.mp4']);
});

test('only distinct runners reporting 429 within 30s pause peers', async () => {
  const timer = clock();
  let last, deadline = 0;
  const sql = async (strings, ...values) => {
    if (strings[0].startsWith('INSERT')) {
      const [, reporter, ms] = values;
      if (last && reporter !== last.reporter && timer.now() - last.at <= 30000) {
        deadline = Math.max(deadline, last.until, timer.now() + ms);
      }
      last = { reporter, at: timer.now(), until: timer.now() + ms };
    }
    return [{ ms: deadline - timer.now() }];
  };
  const first = driveCooldown(sql, 'shared', timer.now, 'a');
  const second = driveCooldown(sql, 'shared', timer.now, 'b');
  await first.publish(15000);
  await first.publish(15000);
  assert.equal(await second.remaining(), 0);
  await timer.sleep(31000);
  await second.publish(5000);
  assert.equal(await first.remaining(), 0);
  await timer.sleep(2100);
  await first.publish(20000);
  assert.equal(await second.remaining(), 20000);
  await timer.sleep(20000);
  assert.equal(await second.remaining(), 0);
});

test('encode seeks into the fully downloaded multipart file with no network reads', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = args => promisify(execFile)('ffmpeg', ['-v','error', ...args], { cwd });
  await run(['-f','lavfi','-i','testsrc2=s=160x90:r=10:d=80','-f','lavfi','-i',
    'anullsrc=r=96000:cl=7.1:d=80','-c:v','libx264','-g','20','-c:a','pcm_s16le','input.mov']);
  const { source, requests } = await fixture(t, fs.readFileSync(path.join(cwd, 'input.mov')));
  const local = path.join(cwd, 'download.mov');
  await downloadFullSource(source, local);
  assert.deepEqual(fs.readFileSync(local), fs.readFileSync(path.join(cwd, 'input.mov')));
  const count = requests.length;
  const args = input => ['-xerror','-ss','38','-i',input,'-t','4','-map','0:v','-map','0:a','-f','framemd5','-'];
  const actual = await run(args(local));
  const expected = await run(args('input.mov'));
  assert.equal(actual.stdout, expected.stdout);
  assert.equal(requests.length, count);
});

test('full file GET resumes a truncated response at the same byte after 429', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = Buffer.alloc(5 * 1024 ** 2 + 7, 42);
  data.fill(123, 9000, 12000);
  const requests = [];
  const server = http.createServer((req, res) => {
    const [, a, b] = req.headers.range ? req.headers.range.match(/bytes=(\d+)-(\d+)/).map(Number) : [null, 0, data.length - 1];
    requests.push([a, b]);
    if (a === 9000 && requests.filter(([start]) => start === a).length === 1) {
      return res.writeHead(429, { 'Retry-After': '12' }).end();
    }
    res.writeHead(206, { 'Content-Range': 'bytes ' + a + '-' + b + '/' + data.length });
    res.end(data.subarray(a, a === 0 ? 9000 : b + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const timer = clock();
  const file = path.join(dir, 'out');
  await downloadFullSource({
    totalBytes: data.length, downloadUrl: 'http://127.0.0.1:' + server.address().port,
  }, file, null, timer);
  assert.equal(requests.length, 3);
  assert.equal(requests.filter(([start]) => start === 9000).length, 2);
  assert.ok(timer.waits.some(ms => ms >= 12000));
  assert.deepEqual(fs.readFileSync(file), data);
});

test('multipart workers download all parts once with at most four active requests', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'full-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let active = 0, peak = 0;
  const seen = [];
  const server = http.createServer((req, res) => {
    peak = Math.max(peak, ++active);
    seen.push(req.headers.range);
    setTimeout(() => { active--; res.end(req.url.slice(1)); }, 30);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const parts = Array.from({ length: 8 }, (_, id) => ({
    id, startOffset: id, size: 1, downloadUrl: 'http://127.0.0.1:' + server.address().port + '/' + id,
  }));
  const dest = path.join(dir, 'source');
  await downloadFullSource({ parts, isMultipart: true, totalBytes: 8 }, dest);
  assert.equal(peak, 4);
  assert.deepEqual(seen, Array(8).fill(undefined));
  assert.equal(fs.readFileSync(dest, 'utf8'), '01234567');
});
