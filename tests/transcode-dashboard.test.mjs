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
});
