import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { compileFunction } from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shardFmp4Args, getShardInitFileName, getShardSegmentPrefix, getShardManifestFileName,
  parseHlsShardManifest, mergeHlsShardManifests } from '../src/lib/uhdShards.mjs';
import { checkHlsBatch } from '../scripts/hls-batch.mjs';
import { runWithRetry, workerExitCode } from '../scripts/transcode-retry.mjs';
import { retryAfterMs } from '../scripts/upload-limiter.mjs';

const source = fs.readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
function load(name, deps) {
  const fn = source.match(new RegExp('^async function ' + name + '\\([^]*?^\\}', 'm'))[0];
  return compileFunction(fn + '\nreturn ' + name, Object.keys(deps))(...Object.values(deps));
}
const job = { qualityName: '1080p', videoId: 91, versionId: null, runId: 'current' };
function part(index, tier = 1080, fmp4 = false) {
  const qualityName = tier + 'p';
  return { ...job, qualityName, schema: 2, shardCount: 2, shardIndex: index,
    startSec: index * 4, endSec: index * 4 + 4, seconds: 4, totalDurationSec: 4,
    isFmp4: fmp4, initFile: fmp4 ? getShardInitFileName(qualityName, index) : null,
    segments: [{ duration: 4, uri: getShardSegmentPrefix(qualityName, index) + (fmp4 ? '000.m4s' : '000.ts') }],
    videoMeta: { duration: 8 }, qualityMeta: { name: qualityName, tier, is_fmp4: fmp4, width: 1920, height: 1080 } };
}
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hls-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('reject corrupt indices, stale identity, incomplete timing, duplicate assets and format changes', () => {
  for (const change of [
    { shardIndex: 0 }, { shardCount: 3 }, { schema: undefined }, { runId: 'previous' },
    { videoId: 92 }, { videoId: undefined }, { versionId: 1 }, { versionId: undefined },
    { startSec: 5 }, { startSec: 3 }, { startSec: undefined }, { endSec: null }, { endSec: 7 },
    { seconds: 5 }, { seconds: 0 }, { seconds: NaN }, { videoMeta: { duration: 7 } },
    { qualityName: '720p' }, { qualityMeta: { ...part(1).qualityMeta, width: 1000 } },
    { segments: [] }, { segments: part(0).segments }, { totalDurationSec: 3 },
    { segments: [{ duration: 4, uri: 'stream_1080p_s1_001.ts' }] },
    { segments: [{ duration: 0, uri: 'stream_1080p_s1_000.ts' }] }, part(1, 1080, true),
  ]) assert.throws(() => mergeHlsShardManifests([part(0), { ...part(1), ...change }], job), JSON.stringify(change));
  for (const change of [{ videoId: 10 }, { versionId: 11 }, { videoMeta: { duration: 9 } }]) {
    assert.throws(() => mergeHlsShardManifests([0,1].map(i => ({ ...part(i), ...change })), job));
  }
  const old = [part(0), part(1)];
  for (const m of old) for (const key of ['schema','videoId','versionId','startSec','endSec','seconds']) delete m[key];
  assert.equal(mergeHlsShardManifests(old, job).totalDurationSec, 8);
  assert.throws(() => mergeHlsShardManifests([old[0], part(1)], job));
});

test('invalid or missing EXTINF cannot silently become four seconds', () => {
  for (const body of ['a.ts', '#EXTINF:0,\na.ts', '#EXTINF:bad,\na.ts', '#EXTINF:4,', '#EXTINF:4,\n#EXTINF:3,\na.ts']) {
    assert.throws(() => parseHlsShardManifest('#EXTM3U\n' + body + '\n#EXT-X-ENDLIST'));
  }
});

test('worker rejects wrong version or broken HDR after valid SDR without publishing anything', async t => {
  const root = temp(t);
  const writes = [];
  for (const bad of ['version','hdr']) {
    const merge = load('runMergeShardedLane', {
      fs, path, mergeHlsShardManifests, getShardManifestFileName, SHARD_COUNT: 2, TRANSCODE_RUN_ID: job.runId,
      vidNum: job.videoId, versionNum: null, LANE_TIERS: { fhd: 1080 }, SHARDED_LANES: { fhd: {} },
      ensureDbSchemaOnce() {}, sql: async () => [{ onedrive_folder_id: 'folder' }], formatTime: String,
      fetchStreamJsonFile: async (_drive, _folder, file) => {
        const m = part(file.includes('s1') ? 1 : 0, 1080, true);
        if (bad === 'version') m.versionId = 2;
        if (file.includes('_hdr')) {
          m.qualityName = m.qualityMeta.name = '1080p_hdr';
          m.qualityMeta.is_hdr = true;
          m.initFile = getShardInitFileName(m.qualityName, m.shardIndex);
          m.segments[0].uri = 'stream_1080p_hdr_s0_000.m4s';
        }
        return { data: m };
      },
      uploadFileToOneDrive: () => writes.push('PUT'), registerQualitiesAndPublishMaster: () => writes.push('master'),
    });
    await assert.rejects(merge({ targetLane: 'fhd', tempDir: root }), bad === 'version' ? /version/ : /duplicate/);
  }
  assert.deepEqual(writes, []);
});

test('only publish shard JSON after confirmed assets, including fMP4 init', async t => {
  const dir = temp(t);
  const m = part(0, 1080, true);
  const names = ['shard_1080p_s0.json', m.initFile, m.segments[0].uri];
  fs.writeFileSync(path.join(dir, names[0]), JSON.stringify(m));
  fs.writeFileSync(path.join(dir, m.initFile), 'init');
  const uploaded = [];
  let fail = true;
  const send = load('uploadBatchFilesAndCleanup', {
    fs, path, checkHlsBatch, createUploadLimiter: () => ({ max: 2 }),
    runWithConcurrency: (items, max, fn) => Promise.all(items.map(fn)),
    uploadFileToOneDrive: async (_d, _f, name) => {
      if (fail && name.endsWith('.m4s')) throw Error('PUT failed');
      uploaded.push(name);
    },
  });
  const run = () => send('d','f',dir,names,false);
  await assert.rejects(run(), /ENOENT/);
  fs.writeFileSync(path.join(dir, names[2]), '');
  await assert.rejects(run(), /Empty/);
  assert.deepEqual(uploaded, []);
  fs.writeFileSync(path.join(dir, names[2]), 'moof');
  await assert.rejects(run(), /PUT failed/);
  assert.ok(!uploaded.includes(names[0]));
  fail = false;
  await run();
  assert.equal(uploaded.at(-1), names[0]);
});

test('all six lanes use bounded retry, preserving uncertain errors and honoring outstanding deadlines', async () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/transcode.yml', import.meta.url), 'utf8');
  assert.equal(workflow.match(/run: node scripts\/run-transcode.mjs/g).length, 6);
  for (const message of ['invalid argument','invalid data found when processing input','HTTP 429','SIGKILL','timeout']) {
    assert.equal(workerExitCode(Error(message)), 1);
  }
  assert.equal(workerExitCode(Error("FFmpeg exited with code 1: Unknown encoder 'libx265'")), 2);
  assert.equal(workerExitCode({ code: 'ENOSPC' }), 2);
  for (const [code, elapsed, retryAt, expected] of [[0,0,0,0],[2,0,0,0],[1,9600001,0,0],
    [1,9600000,0,15000],[1,1000,81000,80000],[1,40000,20000,15000],[1,0,86400000,0]]) {
    let now = 0, calls = 0, waited = 0;
    const status = await runWithRetry(async () => {
      calls++; now += elapsed;
      return { code, retryAt };
    }, { now: () => now, random: () => 0, sleep: async ms => { waited += ms; } });
    assert.deepEqual([status, calls, waited], [code, expected ? 2 : 1, expected]);
  }
  const messages = [];
  const request = load('fetchWithRetry', {
    process: { send: m => messages.push(m) }, retryAfterMs,
    fetch: async () => new Response(null, { status: 503, headers: { 'Retry-After': '120' } }),
  });
  const before = Date.now();
  await request('local', {}, 1);
  assert.ok(messages[0].retryAt >= before + 120000);
});

const hasFFmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('fractional frame rate fMP4 keeps audio and video across seeks and a short tail', { skip: !hasFFmpeg }, t => {
  const cwd = temp(t);
  const run = args => execFileSync('ffmpeg', ['-v','error',...args], { cwd, encoding: 'utf8' });
  run(['-f','lavfi','-i','testsrc2=s=256x144:r=30000/1001:d=10',
    '-f','lavfi','-i','sine=r=48000:d=10','-c:v','libx264','-g','60','-c:a','aac','source.mp4']);
  const qualityName = '144p';
  const parts = [0,1,2].map(index => {
    const startSec = index * 4;
    const name = index + '.m3u8';
    run(['-ss',String(startSec),'-i','source.mp4',...(index < 2 ? ['-t','4'] : []),
      '-c:v','libx264','-g','120','-c:a','aac','-f','hls','-hls_time','4','-hls_playlist_type','vod',
      '-hls_segment_type','fmp4',...shardFmp4Args(startSec),
      '-hls_fmp4_init_filename',getShardInitFileName(qualityName,index),
      '-hls_segment_filename',getShardSegmentPrefix(qualityName,index) + '%03d.m4s',name]);
    const parsed = parseHlsShardManifest(fs.readFileSync(path.join(cwd,name),'utf8'),
      { qualityName, shardIndex:index, shardCount:3, isFmp4:true });
    const endSec = Math.min(10,startSec + 4);
    return { ...part(index,144,true), ...parsed, endSec, seconds:endSec-startSec,
      videoMeta:{ duration:10, fps:30000/1001 } };
  });
  const merged = mergeHlsShardManifests(parts,{ ...job, qualityName });
  fs.writeFileSync(path.join(cwd,'all.m3u8'),merged.playlistText);
  const frames = run(['-i','all.m3u8','-map','0:v','-map','0:a','-fps_mode','passthrough','-f','framemd5','-']);
  assert.equal(frames.match(/^0,/gm).length,300);
  const samples = frames.split(/\r?\n/).filter(s => s.startsWith('1,')).reduce((n,line) => n + Number(line.split(',')[3]),0);
  assert.ok(Math.abs(samples - 480000) < 4800, String(samples));
});

for (const fmp4 of [false,true]) for (const [width, tier] of [[256,144],[426,240],[640,360],[854,480],[1280,720],[1920,1080],[2560,1440],[3840,2160]]) {
  test('FFmpeg encodes, joins and decodes ' + tier + 'p ' + (fmp4 ? 'fMP4' : 'TS') + ' with all frames', {
    skip: !hasFFmpeg,
  }, t => {
    const cwd = temp(t);
    const run = args => execFileSync('ffmpeg', ['-v','error',...args], { cwd, encoding: 'utf8' });
    const qualityName = tier + 'p';
    const shards = [1,0].map(index => {
      const name = getShardManifestFileName(qualityName, index);
      const playlist = index + '.m3u8';
      run(['-f','lavfi','-i','color=' + (index ? 'red' : 'blue') + ':s=' + width + 'x' + tier + ':r=2:d=4',
        '-c:v','libx264','-threads','2','-preset','ultrafast','-g','8','-f','hls','-hls_time','4','-hls_playlist_type','vod',
        ...(fmp4 ? ['-hls_segment_type','fmp4',...shardFmp4Args(index * 4),'-hls_fmp4_init_filename',getShardInitFileName(qualityName,index)] : []),
        '-hls_segment_filename',getShardSegmentPrefix(qualityName,index) + (fmp4 ? '%03d.m4s' : '%03d.ts'),playlist]);
      const parsed = parseHlsShardManifest(fs.readFileSync(path.join(cwd,playlist),'utf8'),
        { qualityName, shardIndex:index, shardCount:2, isFmp4:fmp4 });
      const m = { ...part(index,tier,fmp4), ...parsed };
      Object.assign(m.qualityMeta, { width, height: tier });
      fs.writeFileSync(path.join(cwd,name), JSON.stringify(m));
      return m;
    });
    checkHlsBatch(cwd, fs.readdirSync(cwd));
    const out = mergeHlsShardManifests(shards, { ...job, qualityName });
    assert.equal(out.totalDurationSec, 8);
    fs.writeFileSync(path.join(cwd,'merged.m3u8'),out.playlistText);
    const decoded = run(['-i','merged.m3u8','-map','0:v','-fps_mode','passthrough','-f','framemd5','-']);
    const frames = decoded.split(/\r?\n/).filter(s => s.startsWith('0,')).map(s => s.split(',').at(-1));
    assert.equal(frames.length,16);
    assert.equal(new Set(frames.slice(0,8)).size,1);
    assert.equal(new Set(frames.slice(8)).size,1);
    assert.notEqual(frames[0],frames[8]);
  });
}
