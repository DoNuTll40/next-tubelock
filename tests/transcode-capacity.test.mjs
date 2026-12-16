import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { enqueue, replenish, claim, finish, workerEnv } from '../scripts/transcode-queue.mjs';
import { computeLaneShardPlan } from '../src/lib/uhdShards.mjs';

const empty = () => ({ clips: [], slots: [] });
const add = (state, id, only = '') => enqueue(state, {
  GITHUB_RUN_ID: id, VIDEO_ID: id, RAW_FILE_NAME: id + '.mp4', ONLY_LANE: only,
});
const parts = count => Array.from({ length: count }, (_, index) => ({ index, count }));
const lanes = ['hd', 'fhd', 'qhd', 'uhd'];

test('all 20 busy, late upload gets first available workers, then capacity returns to first clip', () => {
  const state = empty();
  add(state, '1', 'uhd');
  const [planner] = replenish(state, 0);
  claim(state, planner, 0);
  finish(state, planner, true, parts(50));
  const pool = replenish(state, 0);
  assert.equal(pool.length, 20);
  for (const ticket of pool) assert.equal(claim(state, ticket, 0).clip.video, '1');
  assert.deepEqual(replenish(state, 0), []);
  finish(state, pool[0], true);
  const [reserved] = replenish(state, 1);
  add(state, '2', 'fast_sd,hd');
  assert.deepEqual(replenish(state, 1), []);
  const sd = claim(state, reserved, 1);
  assert.equal(sd.clip.video, '2');
  assert.equal(sd.task.lane, 'fast_sd');
  assert.equal(claim(state, reserved, 1), null);
  finish(state, pool[1], true);
  const [plan] = replenish(state, 2);
  assert.equal(claim(state, plan, 2).task.lane, 'plan_hd');
  finish(state, plan, true, parts(2));
  finish(state, pool[2], true);
  const hd = replenish(state, 3);
  assert.equal(hd.length, 2);
  for (const ticket of hd) {
    const work = claim(state, ticket, 3);
    assert.equal(work.task.lane, 'hd');
    assert.equal(work.clip.video, '2');
    finish(state, ticket, true);
  }
  finish(state, reserved, true);
  for (const lane of ['merge_hd','finalize']) {
    replenish(state, 4);
    const slot = state.slots.find(s => !s.task);
    assert.equal(claim(state, slot.ticket, 4).task.lane, lane);
    finish(state, slot.ticket, true);
  }
  replenish(state, 5);
  for (const slot of state.slots.filter(s => !s.task)) assert.equal(claim(state, slot.ticket, 5).clip.video, '1');
  assert.equal(state.slots.length, 20);
  assert.equal(new Set(state.slots.map(s => s.task.index)).size, 20);
});

test('staggered clips finish out of order with one merge per tier and one finalize per clip', () => {
  const state = empty();
  const seen = new Set();
  const counts = { plan_hd: 4, plan_fhd: 10, plan_qhd: 0, plan_uhd: 1 };
  let seed = 31;
  for (let i = 0; i < 500; i++) {
    if (i % 11 === 0 && i < 110) add(state, String(i / 11));
    replenish(state, i);
    for (const slot of state.slots.filter(s => !s.task)) {
      const { clip, task } = claim(state, slot.ticket, i);
      const name = [clip.id, task.lane, task.index ?? 0].join('/');
      assert.ok(!seen.has(name), name);
      seen.add(name);
      if (task.lane === 'finalize') {
        assert.equal(clip.todo.length, 0);
        assert.equal(state.slots.filter(s => s.clip === clip.id).length, 1);
      }
    }
    assert.ok(state.slots.length <= 20);
    if (!state.slots.length) break;
    seed = (seed * 48271) % 2147483647;
    const s = state.slots[seed % state.slots.length];
    finish(state, s.ticket, true, parts(counts[s.task.lane] ?? 0));
  }
  assert.deepEqual(state, empty());
  assert.equal(seen.size, 10 * (5 + 15 + 2 + 1));
  for (let i = 0; i < 10; i++) {
    for (const lane of ['merge_hd', 'merge_fhd', 'finalize']) assert.ok(seen.has(i + '/' + lane + '/0'));
  }
});

test('a failed or expired shard prevents merge and signals finalize to keep the raw file', () => {
  const state = empty();
  add(state, '1', '1080p');
  const [plan] = replenish(state, 0);
  claim(state, plan, 0);
  finish(state, plan, true, parts(2));
  const [a, b] = replenish(state, 0);
  claim(state, a, 0);
  claim(state, b, 0);
  finish(state, a, true);
  const [final] = replenish(state, 366 * 60000);
  finish(state, b, true);
  const job = claim(state, final, 366 * 60000);
  assert.equal(job.task.lane, 'finalize');
  assert.equal(workerEnv(job).LANE_FHD_RESULT, 'failure');
  finish(state, final, true);
  assert.deepEqual(state, empty());
});

test('replacements wait for old writes and preserve version identity', () => {
  const state = empty();
  add(state, '1');
  const [first, second] = replenish(state, 0);
  claim(state, first, 0);
  enqueue(state, { GITHUB_RUN_ID: '2', VIDEO_ID: '1', RAW_FILE_NAME: 'new.mp4' });
  assert.equal(claim(state, second, 1), null);
  finish(state, first, true);
  replenish(state, 2);
  const job = claim(state, state.slots[0].ticket, 2);
  assert.equal(workerEnv(job).TRANSCODE_RUN_ID, '2');
  assert.equal(workerEnv(job).RAW_FILE_NAME, 'new.mp4');
  assert.equal(state.clips.length, 1);
});

test('long 60fps HDR encodes run in waves with contiguous 4s cuts, copies stay single', () => {
  for (const lane of lanes) {
    const opts = { lane, durationSec: 8 * 3600, isHdr: true, fps: 60, guardJobDuration: true, queueSlices: true };
    const plan = computeLaneShardPlan(opts);
    assert.ok(plan.shardCount <= 96);
    assert.ok(plan.shardCount > 2);
    let start = 0;
    for (const shard of plan.shards) {
      assert.equal(shard.startSec, start);
      assert.equal(start % 4, 0);
      assert.ok(shard.durationSec <= { hd: 4050, fhd: 2700, qhd: 1350, uhd: 810 }[lane] + 4);
      start += shard.durationSec;
    }
    assert.equal(start, opts.durationSec);
    assert.equal(computeLaneShardPlan({ ...opts, isHdr: false, maxShards: 1 }).shardCount, 1);
  }
});

test('queue workers have independent timeouts and an interruption cleanup step', () => {
  const workflow = readFileSync(new URL('../.github/workflows/transcode-slot.yml', import.meta.url), 'utf8');
  assert.match(workflow, /max-parallel: 20/);
  assert.match(workflow, /timeout-minutes: 360/);
  assert.match(workflow, /timeout-minutes: 345/);
  assert.match(workflow, /run-transcode-queue.mjs recover/);
});
