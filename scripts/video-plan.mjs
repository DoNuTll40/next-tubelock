import { computeLaneShardPlan, parseOnlyLanes } from '../src/lib/uhdShards.mjs';
import { supportsRendition } from '../src/lib/transcodeResolution.mjs';

const lanes = ['fast_sd', 'sd', 'hd', 'fhd', 'qhd', 'uhd'];
const runnerBudget = 16;
const tiers = [144, 240, 720, 1080, 1440, 2160];
// Only a copied source releases slots. Higher, absent tiers never contribute.
const uploadLimits = [1, 2, 2, 2, 4, 5];

export function videoPlan(meta, only) {
  const { srcWidth, srcHeight, duration, fps, isHdr, copyTier } = meta;
  if (!(srcWidth > 0 && srcHeight > 0 && Number.isFinite(duration) && duration > 0)) {
    throw Error('Cannot safely split source without dimensions and duration');
  }
  const selected = parseOnlyLanes(only);
  if (only && !selected.length) throw Error('Unknown lane');
  const highest = tiers.findLastIndex(t => t === 144 || supportsRendition(srcWidth, srcHeight, t));
  const caps = uploadLimits.slice(0, highest + 1);
  if (!selected.length && highest >= 2 && copyTier === tiers[highest]) {
    const released = caps[highest] - 1;
    caps[highest] = 1;
    // Give each spare slot to the smallest lower lane. Break ties by
    // preferring lanes that have not received a slot yet, then lower tiers.
    for (let slot = 0; slot < released; slot++) {
      let next = 0;
      for (let i = 1; i < highest; i++) {
        if (caps[i] < caps[next] ||
            (caps[i] === caps[next] && caps[i] - uploadLimits[i] < caps[next] - uploadLimits[next])) next = i;
      }
      caps[next]++;
    }
  }
  const result = {};
  // Standalone extras run concurrently. Otherwise they follow preview.
  let available = runnerBudget - Number(selected.includes('sd_extras') &&
    !selected.includes('preview') && !selected.includes('fast_sd'));
  lanes.forEach((lane, i) => {
    const group = i < 2 ? 'fast_sd' : lane;
    const target = i === 0 ? 'preview' : i === 1 ? 'standard' : lane;
    if (!caps[i] || (selected.length && !selected.includes(group) && !selected.includes(target))) return;
    const slots = Math.min(caps[i], available);
    const { shards } = computeLaneShardPlan({
      lane: group, durationSec: duration, fps, isHdr, sourceEdge: Math.max(srcWidth, srcHeight),
      guardJobDuration: true, queueSlices: true, runnerSlots: slots,
      maxShards: copyTier === tiers[i] ? 1 : undefined,
    });
    result[lane] = { parallel: Math.min(slots, shards.length), count: shards.length,
      matrix: shards.map(({ index, startSec, endSec, label }) => ({ index, startSec, endSec: endSec ?? '', label, copy: copyTier === tiers[i] })) };
    available -= result[lane].parallel;
  });
  return result;
}

export function planExtras(plans, only, eligible) {
  const selected = parseOnlyLanes(only);
  return eligible && (selected.includes('sd_extras') ||
    Boolean(plans.fast_sd && (!selected.length || selected.includes('fast_sd'))));
}
