import { randomUUID } from 'node:crypto';
import { parseOnlyLanes } from '../src/lib/uhdShards.mjs';

// Leave four of the 20 hosted runners available for non-transcode jobs.
export const capacity = 16;
const tiers = ['fast_sd', 'hd', 'fhd', 'qhd', 'uhd'];
const minute = 60000;

export function enqueue(state, env) {
  const id = env.GITHUB_RUN_ID;
  const lanes = parseOnlyLanes(env.ONLY_LANE);
  if (env.ONLY_LANE?.trim() && !lanes.length) throw Error('Unknown lane');
  if (state.clips.some(c => c.id === id)) return;
  const key = env.VIDEO_ID + '/' + (env.VERSION_ID || '');
  // Finish in-flight writes before a replacement touches the same folder.
  for (const c of state.clips.filter(c => c.key === key)) {
    c.superseded = true;
    c.todo = [];
  }
  const todo = tiers.filter(l => !lanes.length || lanes.includes(l))
    .map(l => ({ lane: 'plan_' + l }));
  state.clips.push({ id, key, video: env.VIDEO_ID, version: env.VERSION_ID || '',
    raw: env.RAW_FILE_NAME, only: env.ONLY_LANE || '', todo, failures: [] });
}

function priority(lane) {
  if (['plan_fast_sd', 'plan_hd', 'merge_fast_sd', 'merge_hd'].includes(lane)) return 0;
  if (lane === 'fast_sd' || lane === 'hd') return 1;
  if (lane === 'finalize' || lane.startsWith('merge_')) return 2;
  if (lane.startsWith('plan_')) return 3;
  return 4;
}

function running(state, clip) {
  return state.slots.filter(s => s.clip === clip.id && s.task);
}

// Tickets reserve capacity, not work. Pick the actual task only when the
// runner starts, so even previously dispatched runners see newer uploads.
export function claim(state, ticket, now, owner) {
  const slot = state.slots.find(s => s.ticket === ticket);
  if (!slot || slot.task) return null;
  // Drain tickets issued by the old 20-slot scheduler without killing jobs.
  if (state.slots.filter(s => s.task).length >= capacity) {
    state.slots.splice(state.slots.indexOf(slot), 1);
    return null;
  }
  let best;
  for (const clip of state.clips) {
    if (!clip.todo.length || state.clips.some(c => c.key === clip.key && c.superseded)) continue;
    const live = running(state, clip);
    for (const task of clip.todo) {
      const laneCount = live.filter(s => s.task.lane === task.lane).length;
      // Prefer the first three SD and two HD slices, then share idle slots.
      const preferred = task.lane === 'fast_sd' ? 3 : task.lane === 'hd' ? 2 : Infinity;
      const rank = laneCount >= preferred ? 4 : priority(task.lane);
      const score = rank * 10000 + live.length * 100 + laneCount;
      if (!best || score < best.score) best = { clip, task, score };
    }
  }
  if (!best) {
    state.slots.splice(state.slots.indexOf(slot), 1);
    return null;
  }
  const { clip, task } = best;
  clip.started ??= now;
  clip.todo.splice(clip.todo.indexOf(task), 1);
  Object.assign(slot, { clip: clip.id, task, owner, started: now, expires: now + 365 * minute });
  return { clip, task, rates: state.rates };
}

export function finish(state, ticket, success, shards = [], now) {
  const slot = state.slots.find(s => s.ticket === ticket);
  if (!slot?.task) return;
  state.slots.splice(state.slots.indexOf(slot), 1);
  const clip = state.clips.find(c => c.id === slot.clip);
  if (clip.superseded) return;
  const { lane, count } = slot.task;
  const { rateKey, durationSec, index } = slot.task;
  // Measure the full slice including downloads and uploads, excluding the
  // short tail and unrelated setup work. Never train on copies or failures.
  if (success && rateKey && count > 1 && index < count - 1 && now > slot.started && durationSec > 0) {
    const speed = durationSec * 1000 / (now - slot.started);
    state.rates ??= {};
    state.rates[rateKey] = (state.rates[rateKey] ?? speed) * 0.75 + speed * 0.25;
  }
  if (!success) clip.failures.push(lane);
  if (lane === 'fast_sd' && count > 1 && success) clip.sdCompleted = (clip.sdCompleted || 0) + 1;
  if (lane === 'finalize') {
    state.clips.splice(state.clips.indexOf(clip), 1);
    return;
  }
  if (success && lane.startsWith('plan_')) {
    const tier = lane.slice(5);
    clip.plans ??= {};
    clip.plans[tier] = { count: shards.length, done: 0 };
    for (const shard of shards) clip.todo.push({ ...shard, lane: tier });
  }
  if (success && clip.plans?.[lane]) clip.plans[lane].done++;
  const live = running(state, clip);
  if (tiers.includes(lane) && count > 1 && !clip.failures.includes(lane) &&
      !clip.todo.some(t => t.lane === lane) && !live.some(s => s.task.lane === lane)) {
    clip.todo.push({ lane: 'merge_' + lane, count, extras: slot.task.extras });
  }
  if (success && lane === 'merge_fast_sd' && slot.task.extras) clip.todo.push({ lane: 'sd_extras' });
  if (!clip.todo.length && !live.length) clip.todo.push({ lane: 'finalize' });
}

export function replenish(state, now) {
  for (const s of [...state.slots]) {
    if (s.expires > now) continue;
    if (s.task) finish(state, s.ticket, false);
    else state.slots.splice(state.slots.indexOf(s), 1);
  }
  state.clips = state.clips.filter(c => !c.superseded || running(state, c).length);
  const pending = state.clips.reduce((n, c) =>
    n + (state.clips.some(old => old.superseded && old.key === c.key) ? 0 : c.todo.length), 0);
  const outstanding = state.slots.filter(s => !s.task).length;
  const tickets = [];
  while (state.slots.length < capacity && tickets.length + outstanding < pending) {
    const ticket = randomUUID();
    state.slots.push({ ticket, expires: now + 30 * minute });
    tickets.push(ticket);
  }
  return tickets;
}

export function workerEnv({ clip, task, rates }) {
  return {
    TRANSCODE_RATES: task.lane.startsWith('plan_') ? JSON.stringify(rates || {}) : '{}',
    TRANSCODE_QUEUE: '1', VIDEO_ID: clip.video, VERSION_ID: clip.version, RAW_FILE_NAME: clip.raw,
    SD_COMPLETED: String(clip.sdCompleted || 0),
    ONLY_LANE: clip.only, TRANSCODE_RUN_ID: clip.id, TRANSCODE_LANE: task.lane,
    SHARD_INDEX: String(task.index ?? 0), SHARD_COUNT: String(task.count ?? 1),
    SHARD_START: String(task.startSec ?? 0), SHARD_END: task.endSecStr || '',
    ...Object.fromEntries(clip.failures.map(l => ['LANE_' + l.toUpperCase() + '_RESULT', 'failure'])),
  };
}
