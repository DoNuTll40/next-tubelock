import { cuesToSrt } from '../src/lib/subtitleUtils.js';
import { validCues } from '../src/lib/subtitleCheckpoint.mjs';
import { checkIntervals, checkpointError, signature } from './subtitle-progress.mjs';
import { recoverSpeech, readingKey, activityProbes, speechGaps } from './recover-speech.mjs';
import { reviewTracks, fragment } from './subtitle-quality.mjs';
import { restoreReport, targetsFrom, checkTiming, untranslated, reviewSummary, summarizeIssues } from './subtitle-review.mjs';
import { localReview, localWindows } from './local-subtitle-review.mjs';
import { protectedCues, recordMeaning } from './subtitle-meaning.mjs';

const overlaps = (a,b)=>a.startMs<b.endMs && a.endMs>b.startMs;
const sameTime = (a,b)=>a.startMs===b.startMs && a.endMs===b.endMs;
const byTime = (a,b)=>a.startMs-b.startMs;

// Legacy reports retained the first hundred rows. Rebuild from the exact
// detector snapshot and verified original tracks, never from a new ASR run.
export function replayReport(prior,source,thai,snapshot,archive) {
  const {audioId,activity,intervals,firstPass,audioDurationSec,sourceLanguage}=snapshot;
  if (!audioId || audioId!==archive.audioId || snapshot.videoId!==archive.videoId ||
      archive.language!==sourceLanguage || signature([cuesToSrt(source),cuesToSrt(thai)])!==prior.trackSignature)
    throw checkpointError('ผลตรวจไม่ตรงกับต้นฉบับ');
  const duration=Math.round(audioDurationSec*1000);
  const windows=[...activityProbes(activity,intervals,firstPass,duration),
    ...speechGaps(intervals,source,duration)].sort((a,b)=>a.start-b.start);
  const {issues}=reviewTracks(source,thai,duration,sourceLanguage,windows,new Set());
  issues.push(...archive.quality.comparison.issues,...archive.quality.timing.issues);
  if(sourceLanguage!=='th') for(const {text,startMs,endMs} of thai)
    if(untranslated(text)) issues.push({kind:'language',startMs,endMs});
  return restoreReport(prior,issues.sort(byTime));
}
const signal = (cue, spans)=>spans.reduce((ms,[a,b])=>
  ms+Math.max(0,Math.min(b,cue.endMs)-Math.max(a,cue.startMs)),0);
const requireCheck = (ok,message)=>{ if (!ok) throw checkpointError(message); };
const safeText = t=>typeof t==='string' && t.trim() && !/[\r\n<>]/.test(t) && !t.includes('-->');

// A classification is a listening hint, never a reason to delete a warning.
export function soundHint(text) {
  const s=text.trim();
  if (/^[啊嗯哦哎呀哈唔啦哇]+[！。，…]*$/u.test(s)) return 'interjection';
  if (/^[[(（](?:呼吸声|喘气|喘息)[\])）]$/u.test(s)) return 'breath';
  if (/^[[(（](?:雑音|音效|音乐|噪音|物音)[\])）]$/u.test(s)) return 'sound';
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
  const fragments=prior.issues.filter(q=>q.kind==='fragment');
  requireCheck(prior.count>0 && speed.length+targets.length+fragments.length===prior.count,'ชนิดคำเตือนไม่รองรับการซ่อมออฟไลน์');
  requireCheck(!Object.keys(plan).length || (plan.audioId===audioId && plan.baseline===baseline),
    'แผนตรวจไม่ตรงกับเสียงหรือซับเดิม');
  const source=structuredClone(existing.original), thai=structuredClone(existing.thai);
  const locked=prior.trackSignature?protectedCues(source,thai,plan.reference,prior):new Set();
  const protectedStarts=new Set([...locked].map(n=>source[n-1]?.startMs));
  const fixes=new Map();
  for (const edit of plan.fragments||[]) {
    const i=edit.cue-1, c=source[i], t=thai[i];
    requireCheck(language!=='th' && Number.isSafeInteger(edit.cue) && c && !locked.has(i+1) &&
      !fixes.has(i) && fragments.some(q=>sameTime(c,q)) && t.text==='[ฟังไม่ชัด]' &&
      edit.listened===true && edit.before===signature([c.startMs,c.endMs,c.text,t.text]) &&
      safeText(edit.source) && safeText(edit.thai) && !untranslated(edit.thai) &&
      !/ฟังไม่ชัด|รอตรวจคำแปล/.test(edit.thai+edit.source),'แก้ได้เฉพาะจุดที่ฟังยืนยันและไม่ได้ล็อก');
    fixes.set(i,edit);
  }
  requireCheck(validCues(source,0,durationMs) && validCues(thai,0,durationMs) &&
    source.length===thai.length && source.every((c,i)=>sameTime(c,thai[i]) && (!i || source[i-1].endMs<=c.startMs)) &&
    speed.every(q=>source.some(c=>sameTime(c,q))),'เวลาแทร็กหรือรายการอ่านเร็วเปลี่ยนไป');
  const {intervals,activity,audit}=checkpoint;
  for (const spans of [intervals,activity]) if (spans.length) checkIntervals(spans,durationMs/1000);
  const focus=plan.focus??fragments;
  const windows=localWindows(prior.issues,durationMs,focus);
  const reviewKey=signature([audioId,baseline,language,plan]);
  if (checkpoint.localPlanKey && checkpoint.localPlanKey!==reviewKey)
    throw checkpointError('แผนซ่อมออฟไลน์เปลี่ยนไประหว่างงาน');
  checkpoint.localPlanKey=reviewKey;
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
  // Initial recovery may have used other gains. Keep them as evidence,
  // never turn two overlapping cuts into independent votes.
  const evidence=Object.entries(audit.requests).filter(([id,r])=>
    id===signature([audioId,checkpoint.model,languageCode,r.start,r.end,r.gain]));
  const consulted=new Set();
  for (const d of audit.decisions) {
    const {start,end}=d.group;
    const relevant=evidence.filter(([,r])=>r.start<end && r.end>start);
    for (const [id] of relevant) consulted.add(id);
    const raw=relevant.flatMap(([,r])=>r.cues).filter(c=>c.startMs<end && c.endMs>start);
    for (const c of raw) {
      if (!fragment(c,language) && wordMatch(c,words) && !candidates.some(x=>overlaps(x,c)))
        candidates.push(c);
    }
    const kinds=new Set([...raw,...words.filter(c=>c.startMs<end && c.endMs>start)].map(c=>soundHint(c.text)));
    observations.push({start,end,kinds:kinds.size?[...kinds]:['unknown'],reasons:d.reasons});
  }
  // Reuse only a time-bound bilingual pair from this exact audio. Other
  // suggestions wait in the private audit for transcription/translation review.
  const pairs=audit.pairs??={};
  const pairKey=c=>signature([audioId,language,c.startMs,c.endMs,c.text]);
  for (const [i,edit] of fixes) {
    source[i].text=edit.source;
    thai[i].text=edit.thai;
    pairs[pairKey(source[i])]=edit.thai;
  }
  const additions=[];
  const accept=(c,t,origin)=>{
    if (!validCues([c],0,durationMs) || !Number.isSafeInteger(c.startMs) || !Number.isSafeInteger(c.endMs) ||
        /\[(ฟังไม่ชัด|รอตรวจคำแปล)\]/.test(t) ||
        source.some(x=>readingKey(x.text)===readingKey(c.text) && Math.abs(x.startMs-c.startMs)<1000) ||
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
    requireCheck(i>=0 && !protectedStarts.has(edit.startMs) && language!=='th' && speed.some(q=>sameTime(q,edit)) &&
      thai[i].text===edit.before && safeText(edit.text) && !untranslated(edit.text) &&
      edit.text.length<edit.before.length,'คำแปลหรือเวลาเดิมเปลี่ยนไป');
    thai[i].text=edit.text;
  }
  const timing=checkTiming(source,thai,intervals,durationMs,
    c=>!protectedStarts.has(c.startMs) && speed.some(q=>sameTime(c,q)),activity,true);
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
    !(q.kind==='fragment' && fragments.some(s=>sameTime(s,q))) &&
    !(q.kind==='speed' && speed.some(s=>s.startMs===q.startMs))),
    'คิวใหม่ไม่ผ่านเกณฑ์คุณภาพ');
  requireCheck(existing.original.every((c,i)=>source.some(s=>s.text===(fixes.get(i)?.source??c.text) && s.startMs===c.startMs && s.endMs>=c.endMs)),
    'ซับเดิมจะหายไป');
  quality.issues.sort(byTime);
  quality.count=quality.issues.length;
  if(prior.deferred) quality.deferred=prior.deferred;
  summarizeIssues(quality,prior.roots || prior.reviewed ? prior : {reviewed:reviewSummary(targets,[])});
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
    reused:consulted.size,fragments:fragments.length,repaired:fixes.size,providerRequests:0};
  if (language!=='th') {
    const notes={};
    for (const r of prior.meaning?.issues||[]) {
      if (!r.original?.includes('listen') || fixes.has(r.cue-1)) continue;
      const n=source.findIndex(c=>c.startMs===r.startMs);
      if(n>=0) notes[n+1]='listen';
    }
    quality.meaning=recordMeaning(checkpoint,source,thai,language,notes);
    quality.meaning.protectedCues=source.flatMap((c,i)=>protectedStarts.has(c.startMs)?[i+1]:[]);
    source.forEach((c,i)=>{
      if(!protectedStarts.has(c.startMs) && !/\[(ฟังไม่ชัด|รอตรวจคำแปล)\]/u.test(thai[i].text))
        pairs[pairKey(c)]=thai[i].text;
    });
  }
  audit.review={jobId,baseline,observations,candidates,additions,timing,focus,fragments:plan.fragments||[],shorter:plan.shorter||[],sounds:plan.sounds||[]};
  quality.trackSignature=signature([cuesToSrt(source),cuesToSrt(thai)]);
  checkpoint.quality={quality,timing,output:signature([source,thai])};
  await save('upload');
  return {quality,originalSrt:cuesToSrt(source),thaiSrt:cuesToSrt(thai),totalCues:source.length,
    isThai:language==='th',detectedLangCode:language,totalDurationSec:Math.round(durationMs/1000),modelSummary:model};
}
