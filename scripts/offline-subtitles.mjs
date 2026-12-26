import { cuesToSrt } from '../src/lib/subtitleUtils.js';
import { validCues } from '../src/lib/subtitleCheckpoint.mjs';
import { checkIntervals, checkpointError, signature } from './subtitle-progress.mjs';
import { recoverSpeech, readingKey } from './recover-speech.mjs';
import { reviewTracks, fragment } from './subtitle-quality.mjs';
import { targetsFrom, checkTiming, untranslated, reviewSummary, summarizeIssues } from './subtitle-review.mjs';
import { localReview, localWindows } from './local-subtitle-review.mjs';

const overlaps = (a,b)=>a.startMs<b.endMs && a.endMs>b.startMs;
const sameTime = (a,b)=>a.startMs===b.startMs && a.endMs===b.endMs;
const byTime = (a,b)=>a.startMs-b.startMs;
const signal = (cue, spans)=>spans.reduce((ms,[a,b])=>
  ms+Math.max(0,Math.min(b,cue.endMs)-Math.max(a,cue.startMs)),0);
const requireCheck = (ok,message)=>{ if (!ok) throw checkpointError(message); };
const safeText = t=>typeof t==='string' && t.trim() && !/[\r\n<>]/.test(t) && !t.includes('-->');

// A classification is a listening hint, never a reason to delete a warning.
export function soundHint(text) {
  const s=text.trim();
  if (/^[[（(【](?:息|吐息|呼吸|breath(?:ing)?|หายใจ)[\]）)】]$/iu.test(s)) return 'breath';
  if (/^[[（(【](?:音楽|拍手|雑音|music|noise|เสียงเพลง)[\]）)】]$/iu.test(s)) return 'sound';
  if (/^(?:あ+|はぁ+|えっ?|うん|ん+|ああ|oh|ah|uh|อืม|อ๊ะ)[ー。!！?？…]*$/iu.test(s)) return 'interjection';
  return /[\p{L}\p{N}]/u.test(s) ? 'speech' : 'unknown';
}

// Only contiguous, high-confidence words from a separate recognizer may
// corroborate a complete provider line. Do not stitch across long pauses,
// accept substring matches, or count two cuts of one recording as two votes.
export function wordMatch(cue, local) {
  const key=readingKey(cue.text);
  if (key.length<2 || /^(.)\1+$/u.test(key) || soundHint(cue.text)!=='speech') return false;
  return local.some(c=>{
    const words=c.words||[];
    return words.length>0 && c.noSpeech<0.4 && Math.abs(c.startMs-cue.startMs)<=450 &&
      Math.abs(c.endMs-cue.endMs)<=450 && Math.min(c.endMs,cue.endMs)-Math.max(c.startMs,cue.startMs)>=240 &&
      words.every((w,i)=>w.confidence>=0.7 && w.endMs>w.startMs &&
        (!i || (w.startMs>=words[i-1].endMs && w.startMs-words[i-1].endMs<=350))) &&
      readingKey(words.map(w=>w.text).join(''))===key && readingKey(c.text)===key;
  });
}

export async function offlineReview({existing, prior, audioId, language, languageCode, durationMs,
  file, checkpoint, save, model, logger, plan={}, jobId}) {
  const targets=targetsFrom({quality:prior});
  const speed=prior.issues.filter(q=>q.kind==='speed');
  const baseline=signature(existing.tracks);
  requireCheck(prior.count>0 && speed.length+targets.length===prior.count,'ชนิดคำเตือนไม่รองรับการซ่อมออฟไลน์');
  requireCheck(!Object.keys(plan).length || (plan.audioId===audioId && plan.baseline===baseline),
    'แผนตรวจไม่ตรงกับเสียงหรือซับเดิม');
  const source=structuredClone(existing.original), thai=structuredClone(existing.thai);
  requireCheck(validCues(source,0,durationMs) && validCues(thai,0,durationMs) &&
    source.length===thai.length && source.every((c,i)=>sameTime(c,thai[i]) && (!i || source[i-1].endMs<=c.startMs)) &&
    speed.every(q=>source.some(c=>sameTime(c,q))),'เวลาแทร็กหรือรายการอ่านเร็วเปลี่ยนไป');
  const {intervals,activity,audit}=checkpoint;
  for (const spans of [intervals,activity]) if (spans.length) checkIntervals(spans,durationMs/1000);
  const focus=plan.focus||[];
  const windows=localWindows(prior.issues,durationMs,focus);
  const local=audit.local??={};
  const rows=await localReview({file,audioId,language,windows,model:plan.model,cache:local,
    save:()=>save('recovery')});
  const words=rows.flatMap(r=>r.cues);
  // Cached agreement is deterministic, so replaying a few decisions on
  // restart costs no quota. Persist local recognition above after every cut.
  const verified=targets.length ? await recoverSpeech({checkpoint,targets,intervals,cues:source,
    durationMs,languageCode,logger,cacheOnly:true,save:async phase=>{
      if (!checkpoint.recovery.done || checkpoint.recovery.done%10===0) await save(phase);
    }}) : [];
  const observations=[];
  const candidates=[...verified];
  for (const d of audit.decisions) {
    const {start,end}=d.group;
    const raw=d.requests.flatMap(id=>audit.requests[id].cues).filter(c=>c.startMs<end && c.endMs>start);
    for (const c of raw) {
      if (!fragment(c,language) && wordMatch(c,words) && !candidates.some(x=>overlaps(x,c)))
        candidates.push(c);
    }
    const kinds=new Set(raw.map(c=>soundHint(c.text)));
    observations.push({start,end,kinds:kinds.size?[...kinds]:['unknown'],reasons:d.reasons});
  }
  // Reuse only a time-bound bilingual pair from this exact audio. Other
  // suggestions wait in the private audit for transcription/translation review.
  const pairs=audit.pairs??={};
  const pairKey=c=>signature([audioId,language,c.startMs,c.endMs,c.text]);
  const additions=[];
  const accept=(c,t,origin)=>{
    if (!validCues([c],0,durationMs) || !Number.isSafeInteger(c.startMs) || !Number.isSafeInteger(c.endMs) ||
        !safeText(c.text) || !safeText(t) || (language!=='th' && untranslated(t)) ||
        !targets.some(q=>overlaps(q,c) && c.startMs>=q.startMs-600 && c.endMs<=q.endMs+600) ||
        source.some(x=>overlaps(c,x)) || Math.max(signal(c,intervals),signal(c,activity))<Math.max(240,0.4*(c.endMs-c.startMs))) return false;
    const line={startMs:c.startMs,endMs:c.endMs,text:c.text};
    source.push(line);
    thai.push({...line,text:language==='th'?c.text:t});
    pairs[pairKey(line)]=t;
    additions.push({...line,origin});
    return true;
  };
  for (const c of plan.lines||[]) requireCheck(accept(c,c.thai,'listening'),'คิวที่ฟังทวนไม่ตรงช่วงหรือทับซับเดิม');
  for (const c of candidates) {
    const translation=language==='th'?c.text:pairs[pairKey(c)];
    if (translation && !source.some(x=>readingKey(x.text)===readingKey(c.text) &&
        Math.abs(x.startMs-c.startMs)<1000)) accept(c,translation,'cache');
  }
  source.sort(byTime);
  thai.sort(byTime);
  for (const edit of plan.shorter||[]) {
    const i=source.findIndex(c=>sameTime(c,edit));
    requireCheck(i>=0 && language!=='th' && speed.some(q=>sameTime(q,edit)) &&
      thai[i].text===edit.before && safeText(edit.text) && !untranslated(edit.text) &&
      edit.text.length<edit.before.length,'คำแปลหรือเวลาเดิมเปลี่ยนไป');
    thai[i].text=edit.text;
  }
  const timing=checkTiming(source,thai,intervals,durationMs,
    c=>speed.some(q=>sameTime(c,q)),activity,true);
  // Keep the original fences even when a new line makes a gap shorter than
  // the eight-second detector threshold. Never lose work on the next resume.
  const probes=targets.map(({startMs:start,endMs:end},i)=>{
    const spans=audit.decisions.filter(d=>d.group.target===i+1).flatMap(d=>d.group.spans);
    requireCheck(spans.length>0,'ไม่พบหลักฐานเสียงเดิม กรุณาตรวจไฟล์เสียงและช่วงเวลา');
    return {start,end,spans};
  });
  const quality=reviewTracks(source,thai,durationMs,language,probes,new Set());
  requireCheck(quality.count===quality.issues.length,'รายการตรวจเกินขนาด');
  quality.issues.push(...timing.issues);
  if (language!=='th') for (const c of thai) if (untranslated(c.text))
    quality.issues.push({kind:'language',startMs:c.startMs,endMs:c.endMs});
  requireCheck(!quality.issues.some(q=>q.kind!=='activity' &&
    !(q.kind==='speed' && speed.some(s=>s.startMs===q.startMs))),
    'คิวใหม่ไม่ผ่านเกณฑ์คุณภาพ');
  requireCheck(existing.original.every(c=>source.some(s=>s.text===c.text && s.startMs===c.startMs && s.endMs>=c.endMs)),
    'ซับเดิมจะหายไป');
  quality.issues.sort(byTime);
  requireCheck(quality.issues.length<=100,'รายการตรวจเกินขนาด');
  quality.count=quality.issues.length;
  summarizeIssues(quality,prior);
  quality.reviewed=reviewSummary(targets,source);
  for (const issue of quality.issues.filter(q=>q.kind==='activity')) {
    const hints=observations.filter(o=>o.start<issue.endMs && o.end>issue.startMs).flatMap(o=>o.kinds);
    const spans=probes.filter(p=>p.start<issue.endMs && p.end>issue.startMs)
      .flatMap(p=>p.spans).filter(([a,b])=>a<issue.endMs && b>issue.startMs);
    issue.signalMs=signal(issue,spans);
    issue.sound=(plan.sounds||[]).find(s=>spans.length && spans.every(([a,b])=>
      s.startMs<=Math.max(a,issue.startMs) && s.endMs>=Math.min(b,issue.endMs)))?.kind ||
      (new Set(hints).size===1 && hints[0]!=='speech'?hints[0]:'unknown');
  }
  quality.offline={checked:prior.count,activity:targets.length,speed:speed.length,added:additions.length,
    signalBeforeMs:probes.reduce((n,p,i)=>n+signal(targets[i],p.spans),0),
    signalAfterMs:quality.issues.reduce((n,q)=>n+(q.signalMs||0),0),
    retimed:timing.changes.length,shortened:plan.shorter?.length||0,localWindows:rows.length,
    reused:new Set(audit.decisions.flatMap(d=>d.requests)).size,providerRequests:0};
  audit.review={jobId,baseline,observations,candidates,additions,timing,focus,shorter:plan.shorter||[],sounds:plan.sounds||[]};
  quality.trackSignature=signature([cuesToSrt(source),cuesToSrt(thai)]);
  checkpoint.quality={quality,timing,output:signature([source,thai])};
  await save('upload');
  return {quality,originalSrt:cuesToSrt(source),thaiSrt:cuesToSrt(thai),totalCues:source.length,
    isThai:language==='th',detectedLangCode:language,totalDurationSec:Math.round(durationMs/1000),modelSummary:model};
}
