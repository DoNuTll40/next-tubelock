import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseSrtTimestampToMs, cuesToSrt } from '../src/lib/subtitleUtils.js';
import { transcribeAudio } from './gemini-transcribe.js';
import { checkpointError, signature } from './subtitle-progress.mjs';
import { validCues } from '../src/lib/subtitleCheckpoint.mjs';
import { fragment, suspectAt } from './subtitle-quality.mjs';
import { reviewGroups } from './subtitle-review.mjs';

// Only accept our own generated format. General SRT import normalizes short
// durations, which would move existing cues during an incremental repair.
export function readGeneratedTrack(srt) {
  const cues = srt.trim().split('\n\n').map(block => {
    const [, timing, ...text] = block.split('\n');
    const [startMs, endMs] = timing.split(' --> ').map(t => parseSrtTimestampToMs(t));
    return { startMs, endMs, text: text.join('\n') };
  });
  if (cuesToSrt(cues).trimEnd() !== srt.trimEnd()) throw Error('Cannot preserve existing SRT verbatim');
  return cues;
}

export function speechGaps(intervals, cues, durationMs) {
  const groups = [];
  let left = 0;
  let index = 0;
  for (const cue of [...cues, { startMs: durationMs, endMs: durationMs }]) {
    const right = cue.startMs;
    while (index < intervals.length && intervals[index][1] <= left) index++;
    let group;
    for (let i = index; i < intervals.length && intervals[i][0] < right; i++) {
      const start = Math.max(left, intervals[i][0]);
      const end = Math.min(right, intervals[i][1]);
      if (end - start < 160) continue;
      if (!group || start - group.end > 2000 || end - group.start > 24000) {
        group = { left, right, start, end, voiced: 0, spans: [] };
        groups.push(group);
      }
      group.end = end;
      group.voiced += end - start;
      group.spans.push([start, end]);
    }
    left = Math.max(left, cue.endMs);
  }
  return groups.filter(g => g.voiced >= 480);
}

const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
// Fold equivalent Japanese kana readings, not arbitrary edit distance:
// a single changed digit, polarity or inflection must never count as agreement.
export function readingKey(text) {
  return normalize(text).replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0)-96))
    .replace(/([ぁ-ん])ー{2,}/gu,'$1ー');
}

// A complete utterance can confirm the same words split into two neighbouring
// annotations. Never combine across a speaker change, sentence or long pause.
function alternatives(cues) {
  const result = [...cues];
  for (let i=1;i<cues.length;i++) {
    const a=cues[i-1], b=cues[i];
    if (b.startMs < a.endMs || b.startMs-a.endMs>300 || b.endMs-a.startMs>5000 ||
        /[。！？!?.\n]$/.test(a.text) || /[\[\]\n]/.test(a.text+b.text)) continue;
    result.push({startMs:a.startMs,endMs:b.endMs,text:a.text+' '+b.text});
  }
  return result;
}

// Recognise a complete, identically punctuated Japanese sentence even if one
// encode attached the next phrase. Never infer timing by splitting proportionally.
// Keep only the intersection of the two aligned utterance windows.
function sharedSentence(a,b) {
  if (Math.abs(a.startMs-b.startMs)>650 || Math.abs(a.endMs-b.endMs)>550 ||
      Math.max(a.endMs-a.startMs,b.endMs-b.startMs)>3200) return null;
  const sentences = text => text.normalize('NFKC').trim().split(/(?<=[。?!])/u).map(s=>s.trim());
  const x=sentences(a.text), y=sentences(b.text);
  // Two whole questions sometimes form one cue on one pass and sit inside
  // a longer turn on the other. Require both consecutive boundaries verbatim.
  for (const [short,long] of [[x,y],[y,x]]) {
    if (short.length===2 && long.length>2 && short.every(s=>/^[\p{Script=Han}ぁ-ゖァ-ヺー]{3,}[。!?]$/u.test(s)) &&
        long.some((s,i)=>s===short[0] && long[i+1]===short[1])) return short.join(' ');
  }
  if (Math.abs(a.startMs-b.startMs)>250) return null;
  if (x.length>2 || y.length>2 || x.length+y.length<3) return null;
  const complete = s => /^[\p{Script=Han}ぁ-ゖァ-ヺー]{4,}[。!?]$/u.test(s);
  if (x[0]===y[0] && complete(x[0])) return x[0];
  if (x.length===2 && y.length===2 && x[1]===y[1] && complete(x[1]) &&
      Math.abs(a.endMs-b.endMs)<=200 && Math.max(a.endMs-a.startMs,b.endMs-b.startMs)<=1600) return x[1];
  return null;
}

export function verifiedCues(group, first, second, reject = () => {}) {
  const result = [];
  const compare = group.target ? readingKey : normalize;
  if (group.target) second = alternatives(second);
  for (const cue of first) {
    const key = compare(cue.text);
    if (!/[\p{L}\p{N}]/u.test(key) || /^(.)\1{2,}$/u.test(key) ||
        (group.target && /^(.{2,})\1{2,}$/u.test(key))) { reject('repetition'); continue; }
    const matching = second.filter(other => compare(other.text) === key);
    let match = matching.find(other =>
      Math.abs(other.startMs - cue.startMs) <= 650 &&
      Math.min(other.endMs, cue.endMs) - Math.max(other.startMs, cue.startMs) >= 160);
    let text = cue.text;
    if (!match && group.target && /^ja\b/i.test(group.language)) {
      const aligned = second.filter(other=>sharedSentence(cue,other));
      if (aligned.length===1) {
        match = aligned[0];
        text = sharedSentence(cue,match);
      }
    }
    if (!match) { reject(matching.length ? 'timing' : 'disagreement'); continue; }
    const startMs = Math.max(group.start, cue.startMs, match.startMs, result.at(-1)?.endMs ?? 0);
    const end = Math.min(group.end, cue.endMs, match.endMs);
    const spans = group.spans.filter(([a,b]) => a < end && b > startMs);
    const voiced = spans.reduce((sum, [a,b]) => sum + Math.min(end,b) - Math.max(startMs,a), 0);
    if (voiced < Math.max(240, (end - startMs) * 0.4)) { reject('insufficient-signal'); continue; }
    if (spans.some(([a], i) => i && a - spans[i-1][1] > 1000)) { reject('long-pause'); continue; }
    result.push({ ...cue, text, startMs: Math.max(startMs, spans[0][0]),
      endMs: Math.min(end, spans.at(-1)[1] + 160) });
  }
  return result;
}

// Require agreement across distinct encodes. A blank response or a partial
// match on the initial pair is not enough to give up on a voiced gap.
export async function recoverGroup(group, listen, report = () => {}, accepted = [], reject = () => {}) {
  const attempts = [];
  const settings = group.target ? [[0,360],[9,850]] : group.probe ? [[6, 900], [18, 1500]] :
    group.repair ? [[8, 1200], [18, 1800], [12, 700]] :
    [[18, 480], [22, 700], [20, 320], [24, 900]];
  if (group.target && group.voiced < 240) { reject('insufficient-signal'); return accepted; }
  for (const [gain, padding] of settings) {
    const current = await listen(group, gain, padding);
    if (!current.length) {
      reject('empty');
      if (group.target) break; // Two votes are impossible, do not buy a second empty vote.
    }
    for (const previous of attempts) {
      const confirmed = verifiedCues(group, previous, current, reject);
      if (group.target) confirmed.push(...verifiedCues(group,current,previous));
      for (const cue of confirmed) {
        if (group.target && fragment(cue,group.language)) { reject('fragment'); continue; }
        if (group.probe && /^(?:[あぁはんうーっ\s。、…!?！？]+|[ahum\s.,!?]+)$/iu.test(cue.text)) { reject('nonlexical'); continue; }
        if (accepted.some(other =>
          (other.startMs < cue.endMs && cue.startMs < other.endMs) ||
          (normalize(other.text) === normalize(cue.text) && Math.abs(other.startMs - cue.startMs) <= 650)
        )) continue;
        accepted.push(cue);
      }
    }
    attempts.push(current);
    accepted.sort((a,b) => a.startMs - b.startMs);
    report({ startMs: group.start, gain, returned: current.length, accepted: accepted.length });
    if (attempts.length < 2) continue;
    if (!speechGaps(group.spans, accepted, group.end).length) break;
    // Avoid four requests for a short sound with no transcript at either gain.
    if (group.voiced < 1000 && attempts.every(pass => !pass.length)) break;
  }
  return accepted;
}

// Only probe sustained activity in long, uncovered holes. Fence off both
// already transcribed lines and Silero windows handled by normal recovery.
export function activityProbes(activity, intervals, cues, durationMs) {
  const fences = intervals.map(([startMs,endMs]) => ({ startMs,endMs })).concat(cues)
    .sort((a,b) => a.startMs-b.startMs);
  const merged = [];
  for (const { startMs, endMs } of fences) {
    const last = merged.at(-1);
    if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs,endMs);
    else merged.push({ startMs,endMs });
  }
  const bounded = [];
  for (const [a,b] of activity) {
    for (let start = a; start < b; start += 24000) bounded.push([start,Math.min(start+24000,b)]);
  }
  return speechGaps(bounded,merged,durationMs).filter(g => !merged.length || g.right-g.left >= 8000)
    .map(g => ({ ...g, probe: true }));
}

export function recoveryPlan(intervals, cues, durationMs, language, repair, probes) {
  const fixed = repair ? cues.filter((_,i) => !suspectAt(cues,i,language)) : cues;
  const groups = speechGaps(intervals,fixed,durationMs);
  if (fixed.length !== cues.length) {
    let i = 0;
    for (const group of groups) {
      while (i < cues.length && cues[i].endMs <= group.start) i++;
      if (cues[i]?.startMs < group.end) group.repair = true;
    }
  }
  // Bound additional provider cost even for long recordings with music.
  const budget = Math.min(24, Math.ceil(durationMs / 30000));
  const selected = [...probes].sort((a,b) => b.voiced-a.voiced).slice(0,budget);
  return groups.concat(selected).sort((a,b) => a.start-b.start);
}

export async function recoverSpeech({ file, intervals, cues, durationMs, languageCode, apiKey, request, logger,
  checkpoint = {}, save = async () => {}, listenOverride, repair = false, probes = [], targets }) {
  const groups = targets ? reviewGroups(targets,intervals,checkpoint.activity,cues,durationMs,languageCode) :
    recoveryPlan(intervals,cues,durationMs,languageCode,repair,probes);
  const key = signature([groups, cues, languageCode]);
  const state = checkpoint.recovery ??= { key, total: groups.length, done: 0, cues: [], attempts: {} };
  const audit = checkpoint.audit ??= { requests:{}, decisions:[] };
  if (state.key !== key || state.total !== groups.length || !Number.isInteger(state.done) ||
      state.done < 0 || state.done > groups.length || !validCues(state.cues, 0, durationMs) ||
      !state.attempts || !Object.values(state.attempts).every(items => validCues(items)) ||
      !audit.requests || !Array.isArray(audit.decisions) ||
      !Object.values(audit.requests).every(entry => validCues(entry?.cues))) {
    throw checkpointError('ช่วงตรวจเสียงที่บันทึกไว้ไม่ตรงกับซับต้นฉบับ');
  }
  function bounds(group, padding) {
    const start = Math.max(group.repair ? 0 : group.left, group.start - padding);
    const end = Math.min(group.repair ? durationMs : group.right, group.end + padding);
    return { start,end };
  }
  async function listen(group, gain, padding) {
    const { start,end } = bounds(group,padding);
    const { stdout } = await promisify(execFile)('ffmpeg', [
      '-v','error','-ss',String(start / 1000),'-t',String((end - start) / 1000),'-i',file,
      '-af',`volume=${gain}dB,alimiter=limit=0.9:level=0:latency=1`,
      '-ar','16000','-c:a','libmp3lame','-b:a','64k','-f','mp3','pipe:1',
    ], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
    return transcribeAudio(stdout, start, apiKey, request, { languageCode });
  }
  if (checkpoint.phase === 'asr' || !checkpoint.phase) await save('recovery');
  for (let index = state.done; index < groups.length; index++) {
    const group = groups[index];
    if (group.target) {
      await logger.log('ตรวจจุด ' + group.target + '/' + targets.length + ' • ' + group.start/1000 + '–' + group.end/1000 + ' วินาที', { toDb:true });
    } else if (group.probe || group.repair) {
      await logger.log(`ตรวจ${group.probe ? 'คลื่นเสียงนอก VAD' : 'เศษคำพร้อมบริบท'} ${group.start/1000}–${group.end/1000} วินาที`, { toDb: true });
    }
    if (index % 10 === 0) {
      await logger.log(`ตรวจเสียงที่ยังไม่มีซับ ${index+1}/${groups.length} ช่วง • ยืนยันแล้ว ${state.cues.length} คิว`, { toDb: true });
    }
    // Replay the local agreement checks, never a completed provider request.
    const reasons = {};
    const reject = reason => { reasons[reason] = (reasons[reason] || 0)+1; };
    const requests = [];
    const verified = await recoverGroup(group, async (g, gain, padding) => {
      const id = gain + '-' + padding;
      const {start,end} = bounds(g,padding);
      const token = signature([checkpoint.audioId, checkpoint.model, languageCode, start, end, gain]);
      requests.push(token);
      if (!state.attempts[id]) {
        state.attempts[id] = audit.requests[token]?.cues ?? await (listenOverride || listen)(g, gain, padding);
        audit.requests[token] = {start,end,gain,cues:state.attempts[id]};
        await save('recovery');
      }
      audit.requests[token] ??= {start,end,gain,cues:state.attempts[id]};
      return state.attempts[id].filter(c => {
        if (repair && fragment(c,languageCode)) { reject('fragment'); return false; }
        if (targets && (c.startMs >= g.end || c.endMs <= g.start)) { reject('context-only'); return false; }
        return true;
      });
    }, undefined, [], reject);
    audit.decisions.push({ group, requests, reasons, verified });
    state.cues.push(...verified);
    state.done++;
    state.attempts = {};
    await save('recovery');
  }
  await logger.log(`ตรวจซ้ำแล้วได้ซับเพิ่ม ${state.cues.length} คิว`, { toDb: true });
  return state.cues;
}
