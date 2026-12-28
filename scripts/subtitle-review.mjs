import { cueDisplayUnits, neededReadingMs } from '../src/lib/subtitleUtils.js';
import { checkpointError, signature } from './subtitle-progress.mjs';
import { suspectAt } from './subtitle-quality.mjs';

const intersects = (a,b) => a.startMs < b.endMs && b.startMs < a.endMs;
const clipped = (spans,a,b) => spans.filter(([x,y]) => y > a && x < b)
  .map(([x,y]) => [Math.max(a,x), Math.min(b,y)]);
const duration = spans => spans.reduce((s,[a,b]) => s+b-a,0);

// A saved warning is a fence, never an instruction to fill all the silence.
// Long holes are split near pauses so that short replies aren't hidden inside
// a single high-gain transcription of a long recording.
export function reviewGroups(targets, intervals, activity, cues, durationMs, language = '') {
  if (!Array.isArray(targets) || !targets.length) throw checkpointError('ไม่พบรายการช่วงที่รอตรวจ');
  const groups = [];
  targets.forEach(({startMs:a,endMs:b,kind},i) => {
    if (kind !== 'activity' || !Number.isSafeInteger(a) || !Number.isSafeInteger(b) ||
        a < (targets[i-1]?.endMs ?? 0) || b <= a || b > durationMs ||
        cues.some(c => intersects(c,targets[i]))) throw checkpointError('ช่วงตรวจไม่ตรงกับแทร็กปัจจุบัน');
    const speech = clipped(intervals,a,b).filter(([x,y]) => y-x >= 160);
    const probe = duration(speech) < 480;
    const spans = probe ? clipped(activity,a,b) : speech;
    let start = a;
    while (start < b) {
      let end = b;
      if (b-start > 6400) {
        const pause = spans.find(([,y]) => y >= start+3200 && y <= start+6000);
        end = pause?.[1] ?? start + Math.min(5600,Math.round((b-start)/2));
      }
      const parts = clipped(spans,start,end);
      groups.push({ target:i+1, language, start, end, left:Math.max(0,start-900), right:Math.min(durationMs,end+900),
        spans:parts, voiced:duration(parts), probe });
      start = end;
    }
  });
  return groups;
}

export function restoreReport(prior,issues) {
  if (!Array.isArray(issues) || prior.count!==issues.length || !prior.trackSignature ||
      prior.issues.some(({kind,startMs,endMs},i)=>kind!==issues[i]?.kind ||
        startMs!==issues[i].startMs || endMs!==issues[i].endMs) ||
      issues.some((r,i)=>!Number.isSafeInteger(r.startMs)||!Number.isSafeInteger(r.endMs)||
        r.startMs<0||r.endMs<=r.startMs||r.startMs<issues[i-1]?.startMs))
    throw checkpointError('ผลตรวจที่กู้คืนไม่ตรงกับข้อมูลเดิม');
  // Use the same field order after a JSONB round trip and on first dispatch.
  return {...prior,issues:issues.map(({kind,startMs,endMs})=>({kind,endMs,startMs}))};
}

export function targetsFrom(meta) {
  if (meta?.reviewTargets) return meta.reviewTargets.map(({kind,startMs,endMs}) => ({kind,startMs,endMs}));
  const quality = meta?.quality;
  if (!quality || quality.count !== quality.issues?.length) throw checkpointError('รายการตรวจซับไม่ครบ');
  return quality.issues.filter(q => q.kind === 'activity')
    .map(({kind,startMs,endMs}) => ({kind,startMs,endMs}));
}

export function archiveName(videoId,audioId,language) {
  // Use the existing private checkpoint namespace, including for older players.
  return 'subtitle_gaps_' + signature(['audit-v1',videoId,audioId,language]) + '.json';
}

const foreign = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/u;
export function untranslated(text) {
  return foreign.test(text) || (!/[\u0e01-\u0e5b]/.test(text) && /[a-z]{4}/i.test(text));
}

export function cleanGloss(text) {
  // Use an explicit, complete Thai gloss only. Never silently strip a name
  // or mixed-language clause from the middle of a translated sentence.
  const match = text.match(/^([^\n()]+)\s*\(([ก-๙\s!?.,…]+)\)$/u);
  return match && foreign.test(match[1]) && !/[ก-๙]/.test(match[1]) &&
    /[ก-ฮ]/.test(match[2]) ? match[2].trim() : text;
}

const reading = (a,b) => Math.max(neededReadingMs(a.text),neededReadingMs(b.text));
const tooFast = (a,b) => Math.max(cueDisplayUnits(a.text),cueDisplayUnits(b.text)) >= 10 &&
  a.endMs-a.startMs < reading(a,b)*0.65;

// Extend severely truncated lines only along detected speech and only within
// an available gap. Keep the same start and never steal time from a neighbour.
export function checkTiming(source, thai, intervals, durationMs, editable, activity = [], reviewSpeed = false) {
  const issues = [], changes = [];
  let cursor = 0, acoustic = 0;
  source.forEach((c,i) => {
    const t = thai[i], start = c.startMs;
    while (cursor < intervals.length && intervals[cursor][1] <= start) cursor++;
    const first = intervals[cursor];
    const supported = first && first[0] < c.endMs;
    while (acoustic < activity.length && activity[acoustic][1] <= start) acoustic++;
    if (!supported && !(activity[acoustic]?.[0] < c.endMs)) issues.push({ kind:'timing', startMs:start, endMs:c.endMs });
    if (!tooFast(c,t)) return;
    if (supported && editable(c,i)) {
      const limit = Math.min(source[i+1]?.startMs ?? durationMs, start+reading(c,t),start+5000);
      let end = c.endMs;
      for (let j=cursor; j<intervals.length && intervals[j][0]<limit; j++) {
        if (intervals[j][0]-end > 1000) break;
        end = Math.max(end,Math.min(limit,intervals[j][1]));
      }
      // A short reading tail is safe in a verified gap. Never absorb the next
      // utterance merely because its cue has not yet been transcribed.
      if (reviewSpeed) {
        const nextSignal = [...intervals,...activity].reduce((min,[a]) =>
          a>=c.endMs ? Math.min(min,a) : min,limit);
        end=Math.min(limit,nextSignal,c.endMs+500);
      }
      if (end-c.endMs >= 160) {
        changes.push({ startMs:start, previousEndMs:c.endMs, endMs:end });
        c.endMs = t.endMs = end;
      }
    }
    if (tooFast(c,t)) issues.push({ kind:'speed', startMs:start, endMs:c.endMs });
  });
  return { issues, changes };
}

// Retain only independently supported missing lines, never splice partial
// overlaps or reuse remnants of an incomplete word. Keep the old bilingual pair.
export function protectCoverage(previous, source, thai, intervals, durationMs, language) {
  const issues = [], restored = [], extras = [];
  if (!previous) return { issues, restored };
  let cursor = 0, span = 0;
  previous.original.forEach((old,i) => {
    while (cursor < source.length && source[cursor].endMs <= old.startMs) cursor++;
    if (source[cursor] && intersects(old,source[cursor])) return;
    const translated = previous.thai[i];
    while (span < intervals.length && intervals[span][1] <= old.startMs) span++;
    let voiced = 0;
    for (let j=span;j<intervals.length && intervals[j][0]<old.endMs;j++) {
      voiced += Math.min(old.endMs,intervals[j][1])-Math.max(old.startMs,intervals[j][0]);
    }
    const duplicate = [source[cursor-1],source[cursor]].some(c =>
      c && c.text === old.text && Math.abs(c.startMs-old.startMs) < 3000);
    if (old.endMs<=durationMs && voiced >= Math.max(240,(old.endMs-old.startMs)*0.5) &&
        !duplicate && !suspectAt(previous.original,i,language) && !untranslated(translated.text) &&
        !tooFast(old,translated) && !translated.text.includes('[ฟังไม่ชัด]')) {
      extras.push([{...old},{...translated}]);
      restored.push(i+1);
    } else issues.push({kind:'lost',startMs:old.startMs,endMs:old.endMs});
  });
  for (const [a,b] of extras) {
    source.push(a);
    if (thai !== source) thai.push(b);
  }
  source.sort((a,b)=>a.startMs-b.startMs);
  if (thai !== source) thai.sort((a,b)=>a.startMs-b.startMs);
  return { issues, restored };
}

export function reviewSummary(targets, source) {
  return targets.map(({startMs,endMs},i) => {
    const coveredMs = source.reduce((ms,c)=>ms+Math.max(0,Math.min(endMs,c.endMs)-Math.max(startMs,c.startMs)),0);
    return { target:i+1, startMs,endMs,coveredMs };
  });
}

// Preserve the first warning's ID across splits. A single new line may
// increase the number of fragments without creating another missing phrase.
export function summarizeIssues(quality, prior) {
  const roots = (prior?.roots ?? prior?.reviewed ?? []).map(({target,startMs,endMs}) =>
    ({target,startMs,endMs}));
  let next = Math.max(0,...roots.map(r=>r.target))+1;
  const counts = {}, open = new Set();
  for (const issue of quality.issues) {
    counts[issue.kind]=(counts[issue.kind]||0)+1;
    if (issue.kind!=='activity') continue;
    let root=roots.find(r=>r.startMs<=issue.startMs && r.endMs>=issue.endMs);
    if (!root) {
      root={target:next++,startMs:issue.startMs,endMs:issue.endMs};
      roots.push(root);
    }
    issue.target=root.target;
    open.add(root.target);
  }
  return Object.assign(quality,{roots,counts,openTargets:open.size});
}
