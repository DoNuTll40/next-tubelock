import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceIndex, recoverSpeech } from '../scripts/recover-speech.mjs';
import { offlineReview, soundHint, wordMatch } from '../scripts/offline-subtitles.mjs';
import { localWindows } from '../scripts/local-subtitle-review.mjs';
import { signature, translateSaved } from '../scripts/subtitle-progress.mjs';
import { summarizeIssues } from '../scripts/subtitle-review.mjs';

const cue=(startMs,endMs,text)=>({startMs,endMs,text});
const issue=(startMs,endMs,kind='activity')=>({kind,startMs,endMs});
const logger={log:async()=>{}};
const cp=()=>({audioId:'audio',model:'asr',activity:[],intervals:[[1000,4000],[6000,6900]],
  audit:{requests:{},decisions:[]}});
function add(c,start,end,gain,cues) {
  const id=signature([c.audioId,c.model,'ja-JP',start,end,gain]);
  c.audit.requests[id]={start,end,gain,cues};
  return id;
}
function fixture(){
  const original=[cue(6000,6900,'とてもすばらしい。')], thai=[cue(6000,6900,'ดีจริง ๆ')];
  const tracks=[original,thai];
  return {existing:{original,thai,tracks},prior:{count:2,issues:[issue(1000,4000),issue(6000,6900,'speed')]},
    audioId:'audio',language:'ja',languageCode:'ja-JP',durationMs:10000,checkpoint:cp(),
    logger,model:'asr',save:async()=>{},plan:{audioId:'audio',baseline:signature(tracks)}};
}

test('split ranges reuse a union of archived slices, including silence, without double voting',()=>{
  const c=cp(), line=cue(2300,2900,'ありがとう');
  add(c,640,2800,0,[line]);
  add(c,2400,3360,0,[line]);
  add(c,3360,4360,0,[]);
  const find=evidenceIndex(c,'ja-JP');
  assert.deepEqual(find(1000,4000,0).cues,[line]);
  assert.equal(find(1000,4000,0).complete,true);
  assert.equal(find(1000,4400,0).complete,false);
  assert.equal(find(1000,4000,9).ids.length,0);
  for(const changed of [{audioId:'new'},{model:'new'}])
    assert.equal(evidenceIndex({...c,...changed},'ja-JP')(1000,4000,0).ids.length,0);
  assert.equal(evidenceIndex(c,'en')(1000,4000,0).ids.length,0);
});

test('re-cut at 02:13.758 reuses the partial boosted result with no new paid review call', async()=>{
  const c=cp();
  c.activity=[[132000,134144],[136000,136224],[137472,137824]];
  add(c,128568,134504,0,[cue(132428,133788,'もう一度。')]);
  add(c,133784,138184,0,[cue(138024,138064,'あ')]);
  add(c,128078,134994,9,[cue(132598,133758,'もう一度。')]);
  const out=await recoverSpeech({targets:[issue(133758,137824)],cues:[],durationMs:385195,
    checkpoint:c,intervals:[],languageCode:'ja-JP',listenOverride:assert.fail,logger});
  assert.deepEqual(out,[]);
  assert.equal(c.audit.decisions[0].requests.length,3);
});

test('offline cache misses and a blank first pass never call ASR, and still examine the archived boost',async()=>{
  const c=cp(), id=add(c,150,4850,9,[cue(1700,2600,'いいえ')]);
  const out=await recoverSpeech({targets:[issue(1000,4000)],cacheOnly:true,cues:[],durationMs:10000,
    checkpoint:c,intervals:c.intervals,languageCode:'ja-JP',listenOverride:assert.fail,logger});
  assert.deepEqual(out,[]);
  assert.deepEqual(c.audit.decisions[0].requests,[id]);
  assert.equal(c.audit.decisions[0].reasons.uncached,1);
  assert.equal(Object.keys(c.audit.requests).length,1);
});

test('guarded ASR and translation stop on unknown delivery instead of retrying after a timeout',async()=>{
  const c=cp(), timeout=()=>{throw Error('timeout')};
  let snapshot;
  const run=checkpoint=>recoverSpeech({targets:[issue(1000,4000)],cues:[],durationMs:10000,
    checkpoint,intervals:c.intervals,languageCode:'ja-JP',logger,save:async()=>{snapshot=structuredClone(checkpoint)},
    listenOverride:checkpoint===c?timeout:assert.fail});
  await assert.rejects(run(c),/timeout/);
  await assert.rejects(run(snapshot),{code:'CHECKPOINT_INCOMPATIBLE'});
  const pending=[cue(0,1000,'yes'),cue(2000,3000,'no')];
  let calls=0;
  const translate=checkpoint=>translateSaved({checkpoint,guardRequests:true,pending,context:pending,
    concurrency:1,logger,translate:()=>{calls++;timeout()},save:async()=>{snapshot=structuredClone(checkpoint)}});
  await assert.rejects(translate({}),/timeout/);
  await assert.rejects(translate(snapshot),{code:'CHECKPOINT_INCOMPATIBLE'});
  assert.equal(calls,1);
});

test('same job after interrupted cache replay reuses exact bilingual evidence and keeps original target IDs',async()=>{
  const a=fixture(), line=cue(2000,3000,'はい。');
  add(a.checkpoint,640,4360,0,[line]);
  add(a.checkpoint,150,4850,9,[line]);
  a.checkpoint.audit.pairs={[signature(['audio','ja',2000,3000,line.text])]:'ค่ะ'};
  a.prior.reviewed=[{target:12,startMs:900,endMs:4300}];
  const first=await offlineReview(a);
  assert.equal(first.totalCues,2);
  assert.match(first.thaiSrt,/ค่ะ/);
  assert.equal(first.quality.offline.providerRequests,0);
  assert.equal(first.quality.offline.retimed,1);
  assert.equal(first.quality.offline.signalAfterMs,2000);
  assert.deepEqual(first.quality.issues.map(q=>q.target),[12,12]);
  assert.equal(first.quality.openTargets,1);
  assert.equal(a.existing.original[0].endMs,6900);
  assert.deepEqual(await offlineReview({...a,checkpoint:structuredClone(a.checkpoint)}),first);
  const next=summarizeIssues({issues:[issue(1200,1700),issue(3500,4000)]},first.quality);
  assert.equal(next.openTargets,1);
  assert.equal(next.issues[1].target,12);
});

test('speed-only mode never retimes a neighbour, rewrites the start or sends a translation',async()=>{
  const a=fixture();
  a.prior={count:1,issues:[issue(6000,6900,'speed')]};
  a.existing.original.push(cue(6900,7600,'はい。'));
  a.existing.thai.push(cue(6900,7600,'ค่ะ'));
  a.checkpoint.intervals=[[6000,7600]];
  a.plan={};
  const result=await offlineReview(a);
  assert.equal(result.quality.counts.speed,1);
  assert.equal(result.quality.offline.retimed,0);
  assert.equal(result.quality.offline.providerRequests,0);
  assert.equal(result.quality.offline.localWindows,0);
});

test('reject stale edits, unsupported speech, overlaps, incomplete metadata and worse outputs',async()=>{
  for(const change of [
    a=>a.plan.audioId='unrelated',a=>a.plan.baseline='stale',a=>a.prior.count++,
    a=>a.plan.lines=[{...cue(5500,6300,'はい'),thai:'ค่ะ'}],
    a=>a.plan.lines=[{...cue(1800,1900,'はい'),thai:'ค่ะ'}],
    a=>a.plan.lines=[{...cue(1800,2200,'長くて早すぎる文章'),thai:'ค่ะ'}],
    a=>a.plan.shorter=[{...cue(6000,6900,'ดี'),before:'แก้มือ'}],
    a=>a.existing.thai[0].startMs++,
  ]) {
    const a=fixture();change(a);
    await assert.rejects(offlineReview(a),{code:'CHECKPOINT_INCOMPATIBLE'});
  }
});

test('local confirmation requires complete timed words and rejects noise, repetitions and low confidence',()=>{
  const c=cue(1000,2000,'ありがとう。');
  const local={...c,noSpeech:0.1,words:[{...c,confidence:0.9}]};
  assert.ok(wordMatch(c,[local]));
  for (const patch of [{noSpeech:0.8},{startMs:100},{words:[{...c,confidence:0.1}]},{text:'ありがとうね'}])
    assert.ok(!wordMatch(c,[{...local,...patch}]));
  assert.deepEqual(['[breathing]','【音楽】','うん。','どうしよう。','…'].map(soundHint),
    ['breath','sound','interjection','speech','unknown']);
});

test('focus spans cover the entire 01:33–02:22 gap even outside speech detections',()=>{
  const spans=localWindows([issue(105568,120000)],385195,[issue(93000,142000)]);
  for(let t=93000;t<142000;t+=10) assert.ok(spans.some(([a,b])=>a<=t&&t<b));
  assert.ok(spans.every(([a,b])=>b-a<=8400));
  assert.throws(()=>localWindows([],5000,[issue(1500,5500)]));
});
