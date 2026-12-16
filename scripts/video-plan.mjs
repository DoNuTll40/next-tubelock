import { computeLaneShardPlan, parseOnlyLanes } from '../src/lib/uhdShards.mjs';
import { supportsRendition } from '../src/lib/transcodeResolution.mjs';

const lanes = ['fast_sd', 'sd', 'hd', 'fhd', 'qhd', 'uhd'];
const runnerBudget = 16;
const tiers = [144, 240, 720, 1080, 1440, 2160];
const repairLimits = { fast_sd: 1, sd: 2, hd: 2, fhd: 2, qhd: 4, uhd: 6 };
// Only a copied source releases slots. Higher, absent tiers never contribute.
const uploadLimits = [1, 2, 2, 2, 4, 5];
const copyRecipients = { hd: [0], fhd: [0], qhd: [0, 1, 2], uhd: [1, 2, 3, 4] };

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
    caps[highest] = 1;
    for (const index of copyRecipients[lanes[highest]]) caps[index]++;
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
      guardJobDuration: true, queueSlices: true, runnerSlots: slots, uploadSD: !selected.length,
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
