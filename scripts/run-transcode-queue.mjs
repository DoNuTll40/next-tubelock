import { neon } from '@neondatabase/serverless';
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { claim, enqueue, finish, replenish, workerEnv } from './transcode-queue.mjs';

const env = process.env;
const sql = neon(env.DATABASE_URL);
const key = env.GITHUB_REPOSITORY + ':' + env.GITHUB_REF;
const ticket = env.QUEUE_TICKET;
const owner = env.GITHUB_RUN_ID + ':' + env.GITHUB_RUN_ATTEMPT;

// Compare-and-swap the whole small scheduling ledger. Never hold a database
// transaction while dispatching a workflow, probing a file or running FFmpeg.
async function change(apply) {
  for (let i = 0; i < 60; i++) {
    const [row] = await sql`SELECT revision, body, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms
      FROM transcode_queue WHERE pool = ${key}`;
    if (!row) throw Error('Missing transcode queue');
    const result = apply(row.body, Number(row.ms));
    const updated = await sql`UPDATE transcode_queue SET body = ${JSON.stringify(row.body)}::jsonb,
      revision = revision + 1 WHERE pool = ${key} AND revision = ${row.revision} RETURNING revision`;
    if (updated.length) return result;
    await sleep(30 + Math.random() * 350);
  }
  throw Error('Queue contention exceeded retry budget');
}

async function dispatch(tickets) {
  if (!tickets.length) return;
  const url = env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY +
    '/actions/workflows/transcode-slot.yml/dispatches';
  for (let i = 0; i < 4; i++) {
    try {
      const response = await fetch(url, {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Bearer ' + env.GH_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: env.GITHUB_REF_NAME, inputs: { tickets: JSON.stringify(tickets) } }),
      });
      if (!response.ok) throw Error('Dispatch HTTP ' + response.status);
      console.log('Dispatched runner tickets:', tickets.length);
      return;
    } catch (error) {
      if (i === 3) {
        await change(state => {
          state.slots = state.slots.filter(s => s.task || !tickets.includes(s.ticket));
        });
        throw error;
      }
      await sleep(1500 * 2 ** i);
    }
  }
}

function run(job) {
  const output = env.RUNNER_TEMP + '/transcode-' + ticket + '.txt';
  const args = workerEnv(job);
  const label = 'Video #' + args.VIDEO_ID + ' • ' + args.TRANSCODE_LANE +
    ' ' + (Number(args.SHARD_INDEX) + 1) + '/' + args.SHARD_COUNT;
  console.log(label);
  appendFileSync(env.GITHUB_STEP_SUMMARY, label + '\n');
  const childEnv = { ...env, ...args, GITHUB_OUTPUT: output };
  delete childEnv.GH_TOKEN;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/transcode-worker.js'], { env: childEnv, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(Error(label + ' failed, exit ' + code));
      if (!job.task.lane.startsWith('plan_')) return resolve([]);
      try {
        const data = readFileSync(output, 'utf8');
        const count = Number(data.match(/^shard_count=(\d+)$/m)?.[1]);
        if (count === 0 && /^needs_lane=false$/m.test(data)) return resolve([]);
        const shards = JSON.parse(data.match(/^shard_matrix=(.+)$/m)?.[1]);
        if (!count || shards.length !== count || shards.some((s, i) => s.index !== i || s.count !== count)) {
          throw Error('Planner produced invalid shard matrix');
        }
        resolve(shards);
      } catch (error) { reject(error); }
    });
  });
}

const mode = process.argv[2];
if (mode === 'enqueue') {
  // Serialize even the first two uploads, when the table may not exist yet.
  await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('tubelock.transcode_queue.init'))`,
    sql`CREATE TABLE IF NOT EXISTS transcode_queue (
      pool text PRIMARY KEY, revision bigint NOT NULL DEFAULT 0, body jsonb NOT NULL)`,
  ]);
  await sql`INSERT INTO transcode_queue (pool, body) VALUES (${key}, '{"clips":[],"slots":[]}'::jsonb)
    ON CONFLICT DO NOTHING`;
  await dispatch(await change((state, now) => {
    enqueue(state, env);
    state.setupFailures = 0;
    return replenish(state, now);
  }));
} else if (mode === 'work') {
  const job = await change((state, now) => {
    const next = claim(state, ticket, now, owner);
    if (next) state.setupFailures = 0;
    return next;
  });
  if (job) {
    let shards = [];
    let success = false;
    try {
      shards = await run(job);
      success = true;
    } finally {
      await dispatch(await change((state, now) => {
        finish(state, ticket, success, shards, now);
        return replenish(state, now);
      }));
    }
  }
} else if (mode === 'recover') {
  await dispatch(await change((state, now) => {
    const slot = state.slots.find(s => s.ticket === ticket);
    if (slot?.owner === owner) finish(state, ticket, false);
    else if (slot && !slot.task) {
      // A broken runner image must not recursively launch unlimited jobs.
      state.slots = state.slots.filter(s => s.ticket !== ticket);
      state.setupFailures = (state.setupFailures || 0) + 1;
      if (state.setupFailures >= 3) {
        console.warn('::warning::Repeated setup failures. Holding queue until next admission or healthy worker.');
        return [];
      }
    }
    return replenish(state, now);
  }));
} else throw Error('Unknown queue command');
