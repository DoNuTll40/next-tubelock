import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activeRuns, allocate } from '../scripts/transcode-capacity.mjs';
import { computeLaneShardPlan } from '../src/lib/uhdShards.mjs';

const lanes = ['hd', 'fhd', 'qhd', 'uhd'];
const shards = Array.from({ length: 20 }, (_, index) => ({ index }));

test('queue snapshot includes current run and deduplicates status transitions', async () => {
  const env = { GITHUB_RUN_ID: '12', GITHUB_API_URL: 'https://example.org' };
  const runs = await activeRuns(env, async url => ({
    ok: true,
    json: async () => ({
      workflow_runs: new URL(url).searchParams.get('status') === 'queued'
        ? [{ id: 8 }, { id: 9 }] : [{ id: 9 }, { id: 12 }],
    }),
  }));
  assert.deepEqual(runs, ['8', '9', '12']);
  const fallback = await activeRuns(env, async () => ({ ok: false, status: 403 }));
  assert.equal(allocate('uhd', fallback, '12', shards).parallel, 1);
});

test('each clip gets a smaller parallel budget without losing shards', () => {
  const budgets = [[2,3,6,8], [1,2,2,4], [1,1,1,2], [1,1,1,1]];
  for (const count of [1, 2, 3, 4, 5, 6, 8, 10, 30]) {
    const runs = Array.from({ length: count }, (_, i) => String(i + 1));
    const slots = new Set();
    const nextWave = new Set();
    for (const run of runs) {
      const plans = lanes.map(lane => allocate(lane, runs, run, shards));
      assert.deepEqual(plans.map(p => p.parallel), budgets[Math.min(count, 4) - 1]);
      for (const plan of plans.slice(1)) {
        for (const shard of plan.shards.slice(plan.parallel, 2 * plan.parallel)) nextWave.add(shard.slot);
        assert.deepEqual(plan.shards.map(s => s.index), shards.map(s => s.index));
        for (const { slot } of plan.shards.slice(0, plan.parallel)) {
          assert.ok(slot >= 0 && slot < 17);
          if (count <= 4) assert.ok(!slots.has(slot));
          slots.add(slot);
        }
      }
    }
    if (count <= 3) {
      const primary = count === 1 ? 3 : 2 * count;
      assert.equal(primary + slots.size, [0, 20, 20, 18][count]);
    } else {
      assert.equal(slots.size, Math.max(1, 20 - count * 2));
      assert.equal(nextWave.size, Math.min(17, count * 3));
    }
  }
});

test('long 60fps HDR encodes run in waves with contiguous 4s cuts, copies stay single', () => {
  for (const lane of lanes) {
    const opts = { lane, durationSec: 8 * 3600, isHdr: true, fps: 60, guardJobDuration: true };
    const plan = computeLaneShardPlan(opts);
    const allocation = allocate(lane, ['1','2','3','4'], '2', plan.shards);
    assert.equal(allocation.parallel, 1);
    assert.ok(plan.shardCount > 2);
    let start = 0;
    for (const shard of allocation.shards) {
      assert.equal(shard.startSec, start);
      assert.equal(start % 4, 0);
      assert.ok(shard.durationSec <= { hd: 4050, fhd: 2700, qhd: 1350, uhd: 810 }[lane] + 4);
      start += shard.durationSec;
    }
    assert.equal(start, opts.durationSec);
    assert.equal(computeLaneShardPlan({ ...opts, isHdr: false, maxShards: 1 }).shardCount, 1);
  }
});

test('all tiers plan immediately and start after their own planner without a completion barrier', () => {
  const workflow = readFileSync(new URL('../.github/workflows/transcode.yml', import.meta.url), 'utf8');
  for (const lane of lanes) {
    const plan = workflow.split('  plan-' + lane + ':')[1].split('  lane-' + lane + ':')[0];
    const encode = workflow.split('  lane-' + lane + ':')[1].split('  merge-' + lane + ':')[0];
    assert.match(plan, /steps.capacity.outputs.matrix/);
    assert.match(encode, /max-parallel: .*outputs.parallel/);
    assert.match(encode, /timeout-minutes: 360/);
    if (lane === 'hd') {
      assert.doesNotMatch(plan, /needs:/);
      assert.doesNotMatch(encode, /transcode-high-slot/);
    } else {
      assert.doesNotMatch(plan, /needs:/);
      assert.ok(encode.includes('needs: [plan-' + lane + ']'));
      assert.doesNotMatch(encode, /lane-fast-sd|merge-hd|lane-hd/);
      assert.match(encode, /transcode-high-slot-.*matrix.shard.slot/);
      assert.match(encode, /queue: max/);
    }
  }
});
