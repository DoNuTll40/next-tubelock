import { computeLaneShardPlan, parseOnlyLanes } from '../src/lib/uhdShards.mjs';
import { supportsRendition } from '../src/lib/transcodeResolution.mjs';

const lanes = ['fast_sd', 'sd', 'hd', 'fhd', 'qhd', 'uhd'];
const runnerBudget = 16;
const tiers = [144, 240, 720, 1080, 1440, 2160];
const repairLimits = { fast_sd: 1, sd: 2, hd: 2, fhd: 2, qhd: 4, uhd: 6 };
const limits = [
  [1,2,0,0,0,0], [1,2,0,0,0,0], [1,5,10,0,0,0],
  [1,2,5,8,0,0], [1,2,2,4,7,0], [1,2,2,2,4,5],
];

export function videoPlan(meta, only) {
  const { srcWidth, srcHeight, duration, fps, isHdr, copyTier } = meta;
  if (!(srcWidth > 0 && srcHeight > 0 && Number.isFinite(duration) && duration > 0)) {
    throw Error('Cannot safely split source without dimensions and duration');
  }
  const selected = parseOnlyLanes(only);
  if (only && !selected.length) throw Error('Unknown lane');
  const highest = tiers.findLastIndex(t => t === 144 || supportsRendition(srcWidth, srcHeight, t));
  const caps = [...limits[highest]];
  if (!selected.length && highest >= 2 && copyTier === tiers[highest]) {
    const spare = caps[highest] - 1;
    caps[highest] = 1;
    for (let i = 0; i < spare; i++) caps[highest - 1 - i % (highest - 1)]++;
  }
  const result = {};
  // Standalone extras run concurrently. Otherwise they follow preview.
  let available = runnerBudget - Number(selected.includes('sd_extras') &&
    !selected.includes('preview') && !selected.includes('fast_sd'));
  lanes.forEach((lane, i) => {
    const group = i < 2 ? 'fast_sd' : lane;
    const target = i === 0 ? 'preview' : i === 1 ? 'standard' : lane;
    if (!caps[i] || (selected.length && !selected.includes(group) && !selected.includes(target))) return;
    const slots = selected.length ? Math.min(repairLimits[lane], available) : caps[i];
    const { shards } = computeLaneShardPlan({
      lane: group, durationSec: duration, fps, isHdr, sourceEdge: Math.max(srcWidth, srcHeight),
      guardJobDuration: true, queueSlices: true, repairSlots: selected.length ? slots : 0,
      maxShards: copyTier === tiers[i] ? 1 : undefined,
    });
    result[lane] = { parallel: Math.min(slots, shards.length), count: shards.length,
      matrix: shards.map(({ index, startSec, endSec, label }) => ({ index, startSec, endSec: endSec ?? '', label })) };
    available -= result[lane].parallel;
  });
  if (selected.length) return result;
  // Reclaim unused capacity after copy allocation, shard caps and lane filtering.
  // The lane order gives 144p + Storyboard SD first claim on spare runners.
  const planned = Object.values(result);
  let spare = runnerBudget - planned.reduce((sum, lane) => sum + lane.parallel, 0);
  for (const lane of planned) {
    if (spare <= 0) break;
    const extra = Math.min(spare, lane.count - lane.parallel);
    lane.parallel += extra;
    spare -= extra;
  }
  return result;
}

export function planExtras(plans, only, eligible) {
  const selected = parseOnlyLanes(only);
  return eligible && (selected.includes('sd_extras') ||
    Boolean(plans.fast_sd && (!selected.length || selected.includes('fast_sd'))));
}
