import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { sdSliceArgs, stageSdSlice } from '../scripts/sd-slices.mjs';
import { getShardManifestFileName, mergeHlsShardManifests } from '../src/lib/uhdShards.mjs';

test('SD slices produce continuous HLS and numbered storyboard sheets at the 500s cut', {
  skip: spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-slices-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cwd, args) => execFileSync('ffmpeg', ['-v','error', ...args], { cwd, encoding: 'utf8' });
  const input = path.join(root, 'source.mp4');
  run(root, ['-f','lavfi','-i','color=blue:s=854x480:r=2:d=508','-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=508',
    '-c:v','libx264','-preset','ultrafast','-g','8','-c:a','aac',input]);
  const meta = { duration: 508, srcWidth: 854, srcHeight: 480, videoBitrate: 1000000,
    hasAudio: true, audioChannels: 2, isHdr: false };
  for (const group of ['preview', 'standard']) for (const index of [1, 0]) {
    const dir = path.join(root, group + index);
    fs.mkdirSync(dir);
    const shard = { count: 2, index, startSec: index * 500, endSec: index ? null : 500 };
    const plan = sdSliceArgs({ group, input, meta, shard, toneMap: '', audio: ['-c:a','aac'], keyframes: ['-g','8'] });
    run(dir, plan.args);
    if (plan.storyboardArgs) run(dir, plan.storyboardArgs);
    for (const file of stageSdSlice(dir, plan, shard, meta, 'run')) {
      fs.copyFileSync(path.join(dir, file), path.join(root, file), fs.constants.COPYFILE_EXCL);
    }
  }
  const source = fs.readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
  const functions = ['runMergeShardedLane','generateWebVTT','formatVttTime'].map(name =>
    source.match(new RegExp('^(?:async )?function ' + name + '\\([^]*?^\\}\\r?$', 'm'))[0]);
  const deps = {
    fs, path, getShardManifestFileName, mergeHlsShardManifests, SHARD_COUNT: 2, TRANSCODE_RUN_ID: 'run',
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
    assert.equal((cues.match(/-->/g) || []).length, 102);
    const expected = suffix === '_hd' ? '005' : '002';
    assert.ok(cues.includes('00:08:20.000 --> 00:08:25.000\nsprite' + suffix + '_' + expected + '.jpg#xywh=0,0,'));
    for (const [file] of cues.matchAll(/sprite.*?\.jpg/g)) assert.ok(fs.existsSync(path.join(root, file)));
  }
  for (const tier of [144,240,360,480]) {
    const playlist = tier + 'p.m3u8';
    assert.match(fs.readFileSync(path.join(root, playlist), 'utf8'), /#EXT-X-DISCONTINUITY/);
    assert.match(run(root, ['-i',playlist,'-map','0:v','-map','0:a','-progress','pipe:1','-f','null','-']), /frame=1016\b/);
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
