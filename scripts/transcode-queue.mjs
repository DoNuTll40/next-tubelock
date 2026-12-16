import { randomUUID } from 'node:crypto';
import { parseOnlyLanes } from '../src/lib/uhdShards.mjs';

export const capacity = 20;
const tiers = ['hd', 'fhd', 'qhd', 'uhd'];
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
  const todo = ['fast_sd', ...tiers].filter(l => !lanes.length || lanes.includes(l))
    .map(l => ({ lane: l === 'fast_sd' ? l : 'plan_' + l }));
  state.clips.push({ id, key, video: env.VIDEO_ID, version: env.VERSION_ID || '',
    raw: env.RAW_FILE_NAME, only: env.ONLY_LANE || '', todo, failures: [] });
}

function priority(lane) {
  if (lane === 'fast_sd' || lane === 'plan_hd' || lane === 'merge_hd') return 0;
  if (lane === 'hd') return 1;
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
  let best;
  for (const clip of state.clips) {
    if (!clip.todo.length || state.clips.some(c => c.key === clip.key && c.superseded)) continue;
    const live = running(state, clip);
    for (const task of clip.todo) {
      const laneCount = live.filter(s => s.task.lane === task.lane).length;
      // A new clip gets both initial 720p slices before high tiers. Extra
      // slices for very long inputs share spare capacity with the other tiers.
      const rank = task.lane === 'hd' && laneCount >= 2 ? 4 : priority(task.lane);
      const score = rank * 10000 + live.length * 100 + laneCount;
      if (!best || score < best.score) best = { clip, task, score };
    }
  }
  if (!best) {
    state.slots.splice(state.slots.indexOf(slot), 1);
    return null;
  }
  const { clip, task } = best;
  clip.todo.splice(clip.todo.indexOf(task), 1);
  Object.assign(slot, { clip: clip.id, task, owner, expires: now + 365 * minute });
  return { clip, task };
}

export function finish(state, ticket, success, shards = []) {
  const slot = state.slots.find(s => s.ticket === ticket);
  if (!slot?.task) return;
  state.slots.splice(state.slots.indexOf(slot), 1);
  const clip = state.clips.find(c => c.id === slot.clip);
  if (clip.superseded) return;
  const { lane, count } = slot.task;
  if (!success) clip.failures.push(lane);
  if (lane === 'finalize') {
    state.clips.splice(state.clips.indexOf(clip), 1);
    return;
  }
  if (success && lane.startsWith('plan_')) {
    for (const shard of shards) clip.todo.push({ ...shard, lane: lane.slice(5) });
  }
  const live = running(state, clip);
  if (tiers.includes(lane) && count > 1 && !clip.failures.includes(lane) &&
      !clip.todo.some(t => t.lane === lane) && !live.some(s => s.task.lane === lane)) {
    clip.todo.push({ lane: 'merge_' + lane, count });
  }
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

export function workerEnv({ clip, task }) {
  return {
    TRANSCODE_QUEUE: '1', VIDEO_ID: clip.video, VERSION_ID: clip.version, RAW_FILE_NAME: clip.raw,
    ONLY_LANE: clip.only, TRANSCODE_RUN_ID: clip.id, TRANSCODE_LANE: task.lane,
    SHARD_INDEX: String(task.index ?? 0), SHARD_COUNT: String(task.count ?? 1),
    SHARD_START: String(task.startSec ?? 0), SHARD_END: task.endSecStr || '',
    ...Object.fromEntries(clip.failures.map(l => ['LANE_' + l.toUpperCase() + '_RESULT', 'failure'])),
  };
}
