import test from 'node:test';
import assert from 'node:assert/strict';
import { describeClip, legacyWorkers } from '../src/lib/transcodeDashboard.mjs';

const now = 1_800_000_000_000;
const row = { id: 958, title: 'Test', transcode_progress: 78,
  lane_progress: { run_id: 'run1', lanes: { hd: 95 }, samples: {
    hd_1: { ticket: 'active-secret', percent: 50 }, hd_2: { ticket: 'stale', percent: 90 },
  } } };
function fixture() {
  const task = index => ({ index, lane: 'hd', count: 4, durationSec: 600, rateKey: 'rate' });
  const slot = (index, ticket) => ({ ticket, clip: 'run1', task: task(index),
    expires: now + 20000, started: now - 300000 });
  return {
    rates: { rate: 1 },
    clips: [{ id: 'run1', video: '958', version: '', raw: 'private-name', todo: [task(3)],
      plans: { hd: { count: 4, done: 1 }, uhd: { count: 0, done: 0 } } }],
    slots: [slot(1, 'active-secret'), slot(2, 'second'), { ticket: 'empty' },
      { ...slot(0, 'expired'), expires: now - 1 }, { ...slot(0, 'other'), clip: 'run2' }],
  };
}

test('only claimed unexpired workers count and progress uses completed and partial slices', () => {
  const clip = describeClip(row, fixture(), now);
  assert.equal(clip.workers, 2);
  assert.equal(clip.lanes.length, 1);
  assert.equal(clip.lanes[0].label, '720p');
  assert.equal(clip.percent, 38);
  assert.equal(clip.eta, 750);
  assert.doesNotMatch(JSON.stringify(clip), /private-name|active-secret|ticket|run1|stale/);
});

test('version planning ignores the previous run and does not promise an ETA', () => {
  const state = fixture();
  state.clips.push({ id: 'run2', video: '958', version: '11', todo: [{ lane: 'plan_uhd' }] });
  const clip = describeClip({ ...row, version_id: 11 }, state, now);
  assert.equal(clip.workers, 1);
  assert.equal(clip.percent, 0);
  assert.equal(clip.eta, null);
  assert.equal(clip.lanes[1].phase, 'waiting');
  state.slots = [];
  assert.equal(describeClip({ ...row, version_id: 11 }, state, now).phase, 'waiting');
});

test('legacy counts live jobs only, with unknown distinguished from zero', () => {
  const jobs = ['in_progress', 'queued', 'completed'].map(status => ({
    name: 'Lane 2/5 (720p HD Shard 1/2) #958', status, started_at: new Date(now - 600000).toISOString(),
  }));
  const state = { clips: [], slots: [] };
  assert.equal(legacyWorkers(jobs, 95), null);
  assert.equal(describeClip(row, state, now).workers, null);
  const result = describeClip(row, state, now, legacyWorkers(jobs, 958));
  assert.equal(result.legacy, true);
  assert.equal(result.workers, 1);
  assert.equal(result.lanes[0].workers, 1);
  assert.ok(result.eta > 0);
  assert.equal(describeClip(row, state, now, legacyWorkers(jobs.slice(1), 958)).workers, 0);
});

test('single workflow counts split SD jobs and completed slices', () => {
  const jobs = [
    { name: 'Plan video #958', status: 'completed', conclusion: 'success' },
    { name: 'Lane 1/5 (144p + Storyboard SD Shard 1/2) #958', status: 'completed', conclusion: 'success' },
    { name: 'Lane 1/5 (144p + Storyboard SD Shard 2/2) #958', status: 'queued' },
    { name: 'Lane 1/5 (240p–480p + Storyboard HD Shard 1/1) #958', status: 'in_progress' },
  ];
  const result = describeClip({ ...row, lane_progress: { run_id: '1', samples: {
    sd_0: { ticket: '1', percent: 50 },
  } } }, { clips: [] }, now, legacyWorkers(jobs, 958));
  assert.equal(result.percent, 50);
  assert.equal(result.workers, 1);
  assert.equal(result.pending, 1);
  assert.deepEqual(result.lanes.map(l => [l.label, l.phase, l.workers, l.pending, l.percent]), [
    ['144p + Storyboard SD', 'waiting', 0, 1, 50],
    ['240p–480p + Storyboard HD', 'working', 1, 0, 50],
  ]);
});

function matrixClip(jobs, samples = {}) {
  const data = [{ name: 'Plan video #959', status: 'completed', conclusion: 'success' },
    ...jobs.map(([name, state]) => ({
      name: name + ' #959', status: ['in_progress', 'queued'].includes(state) ? state : 'completed',
      conclusion: ['in_progress', 'queued'].includes(state) ? null : state,
    }))];
  const video = { id: 959, lane_progress: { run_id: '123', lanes: { fast_sd: 100 }, samples } };
  return describeClip(video, { clips: [] }, now, legacyWorkers(data, 959));
}

test('#959 shows 4/5 preview and 5/5 standard separately with the original combined weight', () => {
  const jobs = [];
  for (let i = 1; i <= 5; i++) {
    jobs.push([`Lane 1/5 (144p + Storyboard SD Shard ${i}/5)`, i === 5 ? 'in_progress' : 'success']);
    jobs.push([`Lane 1/5 (240p–480p + Storyboard HD Shard ${i}/5)`, 'success']);
  }
  for (let i = 6; i >= 1; i--) {
    jobs.push([`Lane 2/5 (720p Shard ${i}/6)`, i > 4 ? 'failure' : 'success']);
  }
  jobs.push(['Merge 240p–480p + Storyboard HD', 'success'], ['Lane 3/5 (1080p Shard 1/1)', 'in_progress']);
  const clip = matrixClip(jobs, { fhd_0: { ticket: '123', percent: 99 } });
  assert.equal(clip.percent, 86);
  assert.equal(clip.workers, 2);
  assert.deepEqual(clip.lanes.map(l => [l.label, l.done, l.total, l.percent, l.workers, l.phase]), [
    ['144p + Storyboard SD', 4, 5, 80, 1, 'working'],
    ['240p–480p + Storyboard HD', 5, 5, 100, 0, 'done'],
    ['720p', 4, 6, 67, 0, 'failed'],
    ['1080p', 0, 1, 99, 1, 'working'],
  ]);
  assert.deepEqual(clip.lanes[2].failedShards, [5, 6]);
});

test('matching shard indexes, failures and merges stay in their own storyboard group', () => {
  const jobs = [
    ['Lane 1/5 (144p + Storyboard SD Shard 1/1)', 'in_progress'],
    ['Lane 1/5 (240p–480p + Storyboard HD Shard 1/1)', 'in_progress'],
  ];
  const samples = { fast_sd_0: { ticket: '123', percent: 23 }, sd_0: { ticket: '123', percent: 85 } };
  assert.deepEqual(matrixClip(jobs, samples).lanes.map(l => l.percent), [23, 85]);
  jobs[1][1] = 'success';
  const merge = 'Merge 240p–480p + Storyboard HD';
  const clip = matrixClip([...jobs, [merge, 'in_progress']], samples);
  assert.deepEqual(clip.lanes.map(l => [l.phase, l.percent, l.workers]), [['working', 23, 1], ['merging', 99, 1]]);
  const failed = matrixClip([...jobs, [merge, 'failure']], samples);
  assert.deepEqual(failed.lanes.map(l => l.mergeFailed), [false, true]);
  assert.equal(failed.lanes[1].phase, 'failed');
  assert.deepEqual(matrixClip([jobs[1]]).lanes.map(l => l.label), ['240p–480p + Storyboard HD']);
});

test('old workflows and pooled workers retain one combined SD row', () => {
  const old = legacyWorkers([{ name: 'Lane 1/5 (Fast 144p + Storyboard + 240p/360p/480p + Hi-Res) #958',
    status: 'in_progress' }], 958);
  const video = { ...row, lane_progress: { run_id: 'run1', lanes: { fast_sd: 83 } } };
  assert.deepEqual(describeClip(video, { clips: [] }, now, old).lanes.map(l => l.label), ['SD + Storyboard']);
  const state = { clips: [{ video: '958', id: 'run1', plans: { fast_sd: { count: 2, done: 1 } } }], slots: [] };
  assert.deepEqual(describeClip(video, state, now).lanes.map(l => l.label), ['SD + Storyboard']);
});

test('#956 combined workflow reports all direct lanes, queued work and failed jobs', () => {
  const jobs = [
    { name: 'Lane 1/5 (Fast 144p + Storyboard + 240p/360p/480p + Hi-Res) #956', status: 'in_progress' },
    { name: 'Lane 1/5 (144p + Storyboard SD) #956', status: 'completed', conclusion: 'skipped' },
    { name: 'Lane 2/5 (720p HD) #956', status: 'queued' },
    { name: 'Lane 3/5 (1080p Full HD) #956', status: 'completed', conclusion: 'failure' },
    { name: 'Plan 2K Shards #956', status: 'completed', conclusion: 'success' },
    { name: 'Lane 4/5 (1440p 2K Shard 1/2) #956', status: 'completed', conclusion: 'success' },
    { name: 'Lane 4/5 (1440p 2K Shard 2/2) #956', status: 'in_progress' },
  ];
  const video = { id: 956, lane_progress: { run_id: '555', lanes: { fast_sd: 62, hd: 100 },
    samples: { qhd_1: { ticket: '555', percent: 20 } } } };
  const result = describeClip(video, { clips: [] }, now, legacyWorkers(jobs, video.id));
  assert.equal(result.workers, 2);
  assert.equal(result.pending, 1);
  assert.equal(result.failed, true);
  assert.deepEqual(result.lanes.map(l => [l.label, l.percent, l.phase]), [
    ['SD + Storyboard', 62, 'working'], ['720p', 0, 'waiting'],
    ['1080p', 0, 'failed'], ['2K', 60, 'working'],
  ]);
});

test('unsharded repair names identify each storyboard and audio job without a planner', () => {
  const video = { id: 963, lane_progress: { run_id: '555', lanes: { fast_sd: 75, fhd: 100 } } };
  for (const [name, label] of [
    ['(144p + Storyboard SD)', '144p + Storyboard SD'],
    ['(240p–480p + Storyboard HD)', '240p–480p + Storyboard HD'],
    ['Hi-Res and Dolby', 'Hi-Res / Dolby'],
  ]) {
    const jobs = [{ name: 'Lane 1/5 ' + name + ' #963', status: 'in_progress' }];
    const result = describeClip(video, { clips: [] }, now, legacyWorkers(jobs, video.id));
    assert.deepEqual(result.lanes.map(l => l.label), [label]);
    assert.equal(result.workers, 1);
  }
});
