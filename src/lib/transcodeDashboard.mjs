// Lane 1/5 can be one combined SD job or a targeted storyboard/audio repair.
const numberedLanes = ['fast_sd', 'hd', 'fhd', 'qhd', 'uhd'];
const splitLanes = ['fast_sd', 'sd', ...numberedLanes.slice(1), 'sd_extras'];
const labels = {
  fast_sd: '144p + Storyboard SD', sd: '240p–480p + Storyboard HD',
  hd: '720p', fhd: '1080p', qhd: '2K', uhd: '4K', sd_extras: 'Hi-Res / Dolby',
};
const pct = n => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
const tierOf = lane => lane.replace(/^(plan_|merge_)/, '');

function jobLane(name) {
  if (name.startsWith('Finalize')) return 'finalize';
  if (name.startsWith('Lane 1/5 Hi-Res and Dolby')) return 'sd_extras';
  const number = name.match(/^Lane (\d)/)?.[1];
  const prefix = number ? '' : name.startsWith('Merge ') ? 'merge_' : 'plan_';
  if (name.includes('Storyboard HD')) return prefix + 'sd';
  if (number) return numberedLanes[number - 1];
  const resolution = name.match(/720p|1080p|2K|4K/)?.[0];
  return prefix + (numberedLanes.find(lane => labels[lane] === resolution) || 'fast_sd');
}

export function legacyWorkers(jobs, videoId) {
  const matching = jobs.filter(j => j.name.match(/#(\d+)\b/)?.[1] === String(videoId) &&
    /^(Lane [1-5]\/5|Plan |Merge |Finalize )/.test(j.name));
  if (!matching.length) return null;
  const splitSd = matching.some(j => j.conclusion !== 'skipped' &&
    /^Lane 1\/5 .*Storyboard (SD|HD)\b/.test(j.name));
  const plans = {}, todo = [], failures = [];
  const running = [];
  for (const j of matching) {
    if (j.conclusion === 'skipped') continue;
    const lane = jobLane(j.name);
    const shard = j.name.match(/Shard (\d+)\/(\d+)/);
    const task = { lane, index: Number(shard?.[1] || 1) - 1 };
    const failed = ['failure', 'timed_out', 'cancelled'].includes(j.conclusion);
    const encoder = splitLanes.includes(lane);
    if (encoder) {
      const plan = plans[lane] ??= { count: Number(shard?.[2] || 1), single: !shard, done: 0, failedShards: [] };
      if (j.conclusion === 'success') plan.done++;
      if (failed && shard) plan.failedShards.push(task.index + 1);
    }
    if (encoder || lane.startsWith('merge_')) {
      if (j.status !== 'completed' && j.status !== 'in_progress') todo.push(task);
    }
    if (failed) failures.push(lane);
    if (j.status === 'in_progress') running.push({ task, started: Date.parse(j.started_at) });
  }
  return { running, plans, todo, failures, splitSd };
}

function projection(now, start, progress) {
  const elapsed = (now - start) / 1000;
  if (!start || elapsed < 60 || progress < 3 || progress >= 100) return null;
  return Math.ceil(elapsed * (100 - progress) / progress);
}

// Only return presentation fields. Never send the queue ledger, ticket IDs,
// storage paths, raw job logs or another owner's clips to the browser.
export function describeClip(row, state, now, legacy = null) {
  const clip = state.clips.find(c => !c.superseded && c.video === String(row.id) &&
    (c.version || '') === String(row.version_id ?? ''));
  const workflow = legacy?.running ? legacy : null;
  const active = clip ? state.slots.filter(s => s.clip === clip.id && s.task && s.expires > now) : workflow?.running ?? legacy;
  const workers = active || [];
  const todo = clip?.todo || workflow?.todo || [];
  const meta = row.lane_progress || {};
  const current = !clip || String(meta.run_id) === clip.id;
  const lanes = current ? meta.lanes || {} : {};
  const tasks = workers.map(s => s.task);
  const failures = clip?.failures || workflow?.failures || [];
  const tiers = workflow ? splitLanes : numberedLanes;
  const sdCount = (workflow?.plans.fast_sd?.count || 0) + (workflow?.plans.sd?.count || 0);
  const list = [];
  let measured = 0;
  let weight = 0;
  let remaining = 0;
  let slowest = 0;
  let hasEstimate = true;
  for (const lane of tiers) {
    const running = workers.filter(s => tierOf(s.task.lane) === lane);
    const pending = todo.filter(t => tierOf(t.lane) === lane);
    const plan = clip?.plans?.[lane] || workflow?.plans[lane];
    const failed = failures.some(name => tierOf(name) === lane);
    const planning = [...pending, ...running.map(s => s.task)].some(t => t.lane.startsWith('plan_'));
    const merging = [...pending, ...running.map(s => s.task)].some(t => t.lane.startsWith('merge_'));
    // Only include jobs selected for this run, even if the previous run left
    // completed qualities in the database during a repair.
    if (!failed && (plan?.count === 0 || (!plan && !running.length && !pending.length && (workflow || lanes[lane] == null)))) continue;
    const samples = running.map(s => {
      if (s.task.lane !== lane) return null;
      const value = meta.samples?.[lane + '_' + (s.task.index ?? 0)];
      return current && value && value.ticket === (workflow ? String(meta.run_id) : s.ticket) ? value.percent : null;
    });
    let percent = workflow ? 0 : pct(lanes[lane]);
    if (plan?.count) {
      const complete = plan.done === plan.count && !merging && !failed;
      // Combined SD and older unsampled shard jobs publish lane progress
      // directly. A split matrix must not borrow its sibling's percentage.
      if (workflow && (plan.single || !workflow.splitSd) && !plan.done &&
          running.some(s => s.task.lane === lane) && samples.every(sample => sample == null)) {
        percent = Math.min(99, pct(lanes[lane === 'sd' ? 'fast_sd' : lane]));
      } else {
        percent = Math.min(complete ? 100 : 99, pct((plan.done * 100 + samples.reduce((a, b) => a + (b || 0), 0)) / plan.count));
      }
    }
    const phase = failed ? 'failed' : !running.length && pending.length ? 'waiting'
      : planning ? 'planning' : merging ? 'merging' : running.length ? 'working'
        : percent === 100 ? 'done' : 'unknown';
    if (planning || failed) hasEstimate = false;
    const queued = pending.filter(t => t.lane === lane);
    for (const [idx, s] of running.entries()) {
      if (s.task.lane !== lane) continue;
      const rate = state.rates?.[s.task.rateKey];
      const started = s.started || (s.expires - 365 * 60000);
      const seconds = projection(now, started, samples[idx]) ??
        (rate ? s.task.durationSec / rate * (1 - (samples[idx] || 0) / 100) : null);
      if (!plan && !planning && !merging && running.length === 1 && !queued.length) {
        slowest = Math.max(slowest, projection(now, started, percent) || 0);
      }
      if (!seconds) hasEstimate = false;
      else { remaining += seconds; slowest = Math.max(slowest, seconds); }
    }
    for (const task of queued) {
      const seconds = task.durationSec / state.rates?.[task.rateKey];
      if (!seconds) hasEstimate = false;
      else { remaining += seconds; slowest = Math.max(slowest, seconds); }
    }
    // Splitting the display must not double SD's 25-point share of the clip.
    const isSd = lane === 'fast_sd' || lane === 'sd';
    const laneWeight = isSd ? (sdCount ? 25 * (plan?.count || 0) / sdCount : 25)
      : lane === 'sd_extras' ? 0 : 15;
    measured += laneWeight * percent;
    weight += laneWeight;
    const label = !workflow?.splitSd && lane === 'fast_sd' ? 'SD + Storyboard' : labels[lane];
    list.push({ label, percent, phase, workers: running.length, pending: queued.length,
      failedShards: [...(plan?.failedShards || [])].sort((a, b) => a - b),
      mergeFailed: failures.includes('merge_' + lane),
      done: plan?.done ?? null, total: plan?.count ?? null });
  }
  const finishing = tasks.some(t => t.lane === 'finalize');
  const planning = [...tasks, ...todo].some(t => t.lane.startsWith('plan_'));
  const calculated = (clip?.plans || workflow) && !planning && weight > 0;
  const percent = calculated ? Math.min(99, pct(measured / weight)) : current ? pct(row.transcode_progress) : 0;
  const starts = workers.map(s => s.started || (s.expires - 365 * 60000)).filter(Number.isFinite);
  const start = clip?.started || (starts.length ? Math.min(...starts) : null);
  const encoders = tasks.filter(t => tiers.includes(t.lane)).length;
  const eta = !encoders || finishing || failures.length || planning ? null : hasEstimate && remaining
    ? Math.ceil(Math.max(slowest, remaining / encoders))
    : Math.max(slowest, projection(now, start, percent) || 0) || null;
  return {
    id: row.id, versionId: row.version_id, versionLabel: row.version_label,
    title: row.title, percent, eta, lanes: list, workers: active ? workers.length : null,
    pending: todo.length, failed: failures.length > 0, legacy: !clip && !!legacy,
    phase: finishing ? 'finalizing' : tasks.some(t => t.lane === 'sd_extras') ? 'extras'
      : workers.length ? 'working' : clip || row.status === 'QUEUED' ? 'waiting' : 'unknown',
  };
}
