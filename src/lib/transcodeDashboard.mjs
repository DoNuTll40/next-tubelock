const tiers = ['fast_sd', 'hd', 'fhd', 'qhd', 'uhd'];
const weights = [25, 15, 15, 15, 15];
const labels = ['SD + Storyboard', '720p', '1080p', '2K', '4K'];
const pct = n => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
const tierOf = lane => lane.replace(/^(plan_|merge_)/, '');

export function legacyWorkers(jobs, videoId) {
  const matching = jobs.filter(j => j.name.match(/#(\d+)\b/)?.[1] === String(videoId) &&
    /^(Lane [1-5]\/5|Plan |Merge |Finalize )/.test(j.name));
  if (!matching.length) return null;
  const matrix = matching.some(j => j.name.startsWith('Plan video '));
  const plans = {}, todo = [], failures = [];
  const running = [];
  for (const j of matching) {
    const number = j.name.match(/^Lane (\d)/)?.[1];
    const resolution = j.name.match(/720p|1080p|2K|4K/)?.[0];
    const lane = number ? tiers[number - 1] : j.name.startsWith('Finalize') ? 'finalize'
      : (j.name.startsWith('Plan') ? 'plan_' : 'merge_') + (tiers[labels.indexOf(resolution)] || 'fast_sd');
    const shard = j.name.match(/Shard (\d+)\/(\d+)/);
    const task = { lane, index: Number(shard?.[1] || 1) - 1,
      key: j.name.includes('Storyboard HD') ? 'sd' : lane };
    if (matrix && shard) {
      const plan = plans[lane] ??= { count: 0, done: 0 };
      plan.count++;
      if (j.conclusion === 'success') plan.done++;
      if (j.status !== 'completed' && j.status !== 'in_progress') todo.push(task);
    }
    if (j.conclusion === 'failure') failures.push(lane);
    if (j.status === 'in_progress') running.push({ task, started: Date.parse(j.started_at) });
  }
  return matrix ? { running, plans, todo, failures } : running;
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
  const list = [];
  let measured = 0;
  let weight = 0;
  let remaining = 0;
  let slowest = 0;
  let hasEstimate = true;
  for (const [i, lane] of tiers.entries()) {
    const running = workers.filter(s => tierOf(s.task.lane) === lane);
    const pending = todo.filter(t => tierOf(t.lane) === lane);
    const plan = clip?.plans?.[lane] || workflow?.plans[lane];
    const failed = failures.some(name => tierOf(name) === lane);
    const planning = [...pending, ...running.map(s => s.task)].some(t => t.lane.startsWith('plan_'));
    const merging = [...pending, ...running.map(s => s.task)].some(t => t.lane.startsWith('merge_'));
    if (!failed && (plan?.count === 0 || (!plan && !running.length && !pending.length && lanes[lane] == null))) continue;
    const samples = running.map(s => {
      const value = meta.samples?.[(s.task.key || lane) + '_' + (s.task.index ?? 0)];
      return current && value && value.ticket === (workflow ? String(meta.run_id) : s.ticket) ? value.percent : null;
    });
    let percent = pct(lanes[lane]);
    if (plan?.count) {
      percent = Math.min(merging ? 99 : 100, pct((plan.done * 100 + samples.reduce((a, b) => a + (b || 0), 0)) / plan.count));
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
    measured += weights[i] * percent;
    weight += weights[i];
    list.push({ label: labels[i], percent, phase, workers: running.length, pending: queued.length,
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
