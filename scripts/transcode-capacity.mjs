import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Each matrix keeps its full list of short jobs. Limit simultaneous jobs,
// never lengthen a shard to fit a smaller share of the runner pool.
export function allocate(lane, runs, runId, shards) {
  const count = runs.length;
  const limits = count === 1 ? { hd: 2, fhd: 3, qhd: 6, uhd: 8 }
    : count === 2 ? { hd: 1, fhd: 2, qhd: 2, uhd: 4 }
    : count === 3 ? { hd: 1, fhd: 1, qhd: 1, uhd: 2 }
    : { hd: 1, fhd: 1, qhd: 1, uhd: 1 };
  const parallel = Math.min(limits[lane], shards.length);
  if (!parallel) throw Error('Invalid transcode matrix');
  if (lane === 'hd') return { parallel, shards };

  // No completion barrier: the Actions runner pool starts eligible jobs.
  // Reserve capacity for SD and 720p on the first wave only. Keeping that
  // reservation forever would serialize every shard in a ten-clip batch.
  const initialSlots = count < 4 ? 17 : Math.max(1, 20 - 2 * count);
  const rank = Math.max(0, runs.indexOf(String(runId)));
  const start = rank * (limits.fhd + limits.qhd + limits.uhd);
  const offset = { fhd: 0, qhd: limits.fhd, uhd: limits.fhd + limits.qhd }[lane];
  return {
    parallel,
    shards: shards.map(s => {
      const slots = s.index < parallel ? initialSlots : 17;
      return { ...s, slot: (start + offset + s.index % parallel) % slots };
    }),
  };
}

export async function activeRuns(env, request = fetch) {
  const ids = new Set([String(env.GITHUB_RUN_ID)]);
  const base = env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY + '/actions/workflows/transcode.yml/runs';
  try {
    await Promise.all(['queued', 'in_progress', 'waiting', 'pending', 'requested'].map(async status => {
      const response = await request(base + '?per_page=100&status=' + status, {
        headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error('Actions API status ' + response.status);
      for (const run of (await response.json()).workflow_runs) ids.add(String(run.id));
    }));
  } catch (error) {
    console.warn('::warning::Cannot read queue, using minimum parallelism. ' + error.message);
    return [String(env.GITHUB_RUN_ID), 'unknown1', 'unknown2', 'unknown3'];
  }
  return [...ids].sort((a, b) => Number(a) - Number(b));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const runs = await activeRuns(env);
  const { parallel, shards } = allocate(env.LANE, runs, env.GITHUB_RUN_ID, JSON.parse(env.SHARDS));
  console.log(`${env.LANE}: ${runs.length} active/queued runs, ${shards.length} shards, max parallel ${parallel}`);
  appendFileSync(env.GITHUB_OUTPUT, `parallel=${parallel}\nmatrix=${JSON.stringify(shards)}\n`);
}
