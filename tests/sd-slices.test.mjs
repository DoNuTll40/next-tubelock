import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { sdSliceArgs, stageSdSlice, publishStoryboard, storyboardSizes } from '../scripts/sd-slices.mjs';
import { DEFAULT_HLS_SEGMENT_SEC, getShardManifestFileName, mergeHlsShardManifests } from '../src/lib/uhdShards.mjs';

test('sprite tiles follow the source ratio for arbitrary video dimensions', () => {
  for (const [w, h] of [[888,1324], [888,1400], [1024,1024], [2450,672], [684,1234], [854,480]]) {
    const { sd, hd } = storyboardSizes(w, h);
    assert.equal(Math.max(sd.width, sd.height), 160);
    assert.ok(Math.abs(sd.width * h - sd.height * w) <= Math.max(w, h));
    assert.deepEqual(hd, { width: sd.width * 2, height: sd.height * 2 });
  }
});

for (const [duration, cut] of [[508, 500], [308, 156]]) {
test(`SD slices produce continuous HLS and numbered storyboard sheets at the ${cut}s cut`, {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-slices-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cwd, args) => execFileSync('ffmpeg', ['-v','error', ...args], { cwd, encoding: 'utf8' });
  const input = path.join(root, 'source.mp4');
  run(root, ['-f','lavfi','-i',`color=blue:s=854x480:r=2:d=${duration}`,'-f','lavfi','-i',`anullsrc=r=48000:cl=stereo:d=${duration}`,
    '-c:v','libx264','-preset','ultrafast','-g','8','-c:a','aac',input]);
  const meta = { duration, srcWidth: 854, srcHeight: 480, videoBitrate: 1000000,
    hasAudio: true, audioChannels: 2, isHdr: false };
  for (const group of ['preview', 'standard']) for (const index of [1, 0]) {
    const dir = path.join(root, group + index);
    fs.mkdirSync(dir);
    const shard = { count: 2, index, startSec: index * cut, endSec: index ? null : cut };
    const plan = sdSliceArgs({ group, input, meta, shard, toneMap: '', audio: ['-c:a','aac'], keyframes: ['-g','8'] });
    run(dir, plan.args);
    assert.equal(await publishStoryboard(dir, plan, args => run(dir, args), files => {
      for (const file of files) fs.copyFileSync(path.join(dir, file), path.join(root, file), fs.constants.COPYFILE_EXCL);
    }), true);
    for (const file of stageSdSlice(dir, plan, shard, meta, 'run')) {
      fs.copyFileSync(path.join(dir, file), path.join(root, file), fs.constants.COPYFILE_EXCL);
    }
  }
  const source = fs.readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
  const functions = ['runMergeShardedLane','generateWebVTT','formatVttTime'].map(name =>
    source.match(new RegExp('^(?:async )?function ' + name + '\\([^]*?^\\}\\r?$', 'm'))[0]);
  const deps = {
    fs, path, DEFAULT_HLS_SEGMENT_SEC, getShardManifestFileName, mergeHlsShardManifests, SHARD_COUNT: 2, TRANSCODE_RUN_ID: 'run',
    LANE_TIERS: { fast_sd: 144 }, SHARDED_LANES: { fast_sd: {} }, versionNum: null, vidNum: 1,
    ensureDbSchemaOnce() {}, sql: async () => [{ onedrive_folder_id: 'folder' }],
    fetchStreamJsonFile: async (_drive, _folder, file) => ({ data: JSON.parse(fs.readFileSync(path.join(root, file))) }),
    uploadFileToOneDrive: async (_drive, _folder, name, file) => fs.copyFileSync(file, path.join(root, name)),
    registerQualitiesAndPublishMaster: async (_drive, _folder, _dir, list) => list,
    getGraphToken() {}, updateLaneProgress() {}, logger: { log() {} }, formatTime: String,
  };
  const merge = compileFunction(functions.join('\n') + '\nreturn runMergeShardedLane;', Object.keys(deps))(...Object.values(deps));
  for (const group of ['preview','standard']) await merge({ sdGroup: group, targetLane: 'fast_sd', tempDir: root });
  for (const suffix of ['', '_sd', '_hd']) {
    const cues = fs.readFileSync(path.join(root, 'thumbnails' + suffix + '.vtt'), 'utf8');
    assert.equal((cues.match(/-->/g) || []).length, Math.ceil(duration / 5));
    if (cut === 500) {
      const expected = suffix === '_hd' ? '005' : '002';
      assert.ok(cues.includes('00:08:20.000 --> 00:08:25.000\nsprite' + suffix + '_' + expected + '.jpg#xywh=0,0,'));
    } else if (suffix === '_hd') {
      assert.ok(cues.includes('00:04:10.000 --> 00:04:15.000\nsprite_hd_003.jpg#xywh=0,0,'));
    }
    for (const [file] of cues.matchAll(/sprite.*?\.jpg/g)) assert.ok(fs.existsSync(path.join(root, file)));
  }
  for (const tier of [144,240,360,480]) {
    const playlist = tier + 'p.m3u8';
    assert.match(fs.readFileSync(path.join(root, playlist), 'utf8'), /#EXT-X-DISCONTINUITY/);
    assert.match(run(root, ['-i',playlist,'-map','0:v','-map','0:a','-progress','pipe:1','-f','null','-']),
      new RegExp('frame=' + duration * 2 + '\\b'));
  }
  // A permanently failed sheet must neither publish broken cues nor block HLS.
  const manifest = path.join(root, getShardManifestFileName('240p', 1));
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest)), storyboardReady: false }));
  fs.unlinkSync(path.join(root, 'thumbnails_hd.vtt'));
  fs.unlinkSync(path.join(root, '480p.m3u8'));
  await merge({ sdGroup: 'standard', targetLane: 'fast_sd', tempDir: root });
  assert.equal(fs.existsSync(path.join(root, 'thumbnails_hd.vtt')), false);
  assert.ok(fs.existsSync(path.join(root, '480p.m3u8')));
});
}

test('a cut inside a sheet assigns it once and the next runner resumes on its own sheet clock', () => {
  const plan = (index, group) => sdSliceArgs({
    group, input: 'local.mp4', toneMap: '', audio: [], keyframes: [],
    meta: { duration: 308, srcWidth: 3840, srcHeight: 2160 },
    shard: { index, count: 2, startSec: index * 156, endSec: index ? null : 156 },
  });
  const first = plan(0, 'standard');
  const next = plan(1, 'standard');
  assert.deepEqual(first.sprites, ['sprite_hd_001.jpg', 'sprite_hd_002.jpg']);
  assert.deepEqual(next.sprites, ['sprite_hd_003.jpg']);
  assert.equal(first.storyboardSeconds, 250);
  assert.equal(next.storyboardArgs[next.storyboardArgs.indexOf('-ss') + 1], '250');
  assert.equal(next.storyboardSeconds, 58);
  assert.equal(plan(0, 'preview').storyboardSeconds, 308);
  assert.deepEqual(plan(1, 'preview').sprites, []);
  assert.equal(plan(1, 'preview').storyboardArgs, null);
});

test('short tails, exact boundaries and #985 produce all sheets and recover missing JPEGs', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const encode = args => execFileSync('ffmpeg', ['-v', 'error', ...args], { cwd: dir });
  for (const [duration, startSec, group] of [[0.2,0,'preview'], [125,0,'standard'], [501,0,'preview'], [629,316,'standard']]) {
    encode(['-y','-f','lavfi','-i',`color=s=64x64:r=5:d=${duration}`, '-c:v','libx264','input.mp4']);
    const plan = sdSliceArgs({ input: 'input.mp4', group, audio: [], keyframes: [], toneMap: '',
      meta: { duration, srcWidth: 888, srcHeight: 1324 }, shard: { index: 0, startSec, endSec: null } });
    assert.equal(plan.args.join(' ').includes('tile='), false);
    encode(plan.storyboardArgs);
    for (const file of plan.sprites) assert.ok(fs.statSync(path.join(dir, file)).size);
    if (duration !== 629) continue;
    const last = 'sprite_hd_006.jpg';
    const dimensions = execFileSync('ffprobe', ['-v','error','-show_entries','stream=width,height',
      '-of','csv=p=0',last], { cwd: dir, encoding: 'utf8' });
    assert.equal(dimensions.trim(), '1080,1600');
    fs.unlinkSync(path.join(dir, last));
    let uploads = 0;
    const ok = await publishStoryboard(dir, plan, args => {
      if (args !== plan.storyboardArgs) encode(args);
    }, () => { if (++uploads === 1) throw Error('network'); });
    assert.ok(ok && uploads === 2 && fs.statSync(path.join(dir, last)).size);
    fs.unlinkSync(path.join(dir, last));
    assert.equal(await publishStoryboard(dir, plan, () => { throw Error('offline'); }, () => {}), false);
  }
});

test('4000s standard cut bounds each HLS output independently of 32 HD tiles', () => {
  const plan = sdSliceArgs({
    group: 'standard', input: 'local.mp4', toneMap: '', audio: ['-c:a','aac'], keyframes: ['-g','60'],
    meta: { duration: 7491, srcWidth: 1920, srcHeight: 1080, videoBitrate: 4097000, hasAudio: true },
    shard: { index: 0, count: 2, startSec: 0, endSec: 4000 },
  });
  assert.equal(plan.args.includes('-frames:v'), false);
  assert.equal(plan.args.filter(arg => arg === '-t').length, 3);
  assert.equal(plan.sprites.length, 32);
  assert.equal(plan.storyboardArgs[plan.storyboardArgs.indexOf('-frames:v') + 1], '32');
  assert.equal(plan.storyboardArgs.includes('hls'), false);
});
