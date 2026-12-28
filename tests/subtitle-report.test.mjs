import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewTracks } from '../scripts/subtitle-quality.mjs';
import { cueLanguages, sourceChecks, auditMeaning } from '../scripts/subtitle-meaning.mjs';
import { restoreReport, targetsFrom } from '../scripts/subtitle-review.mjs';
import { signature } from '../scripts/subtitle-progress.mjs';
import { offlineReview, soundHint } from '../scripts/offline-subtitles.mjs';
import { cuesToSrt } from '../src/lib/subtitleUtils.js';

test('329 findings survive storage and invalid legacy reconstructions fail closed',()=>{
  const windows=Array.from({length:329},(_,i)=>({start:i*1000,end:i*1000+700,spans:[[i*1000,i*1000+700]]}));
  const q=reviewTracks([],[],330000,'zh',windows,new Set());
  const legacy={...q,trackSignature:'x',issues:q.issues.slice(0,100)};
  assert.equal(q.count,329);
  assert.equal(targetsFrom({quality:restoreReport(legacy,q.issues)}).length,329);
  const roundTrip=q.issues.map(({kind,startMs,endMs})=>({kind,endMs,startMs}));
  assert.equal(signature(restoreReport(legacy,q.issues)),signature(restoreReport(legacy,roundTrip)));
  for (const list of [q.issues.slice(1),q.issues.toReversed(),q.issues.map((r,i)=>i===90?{...r,kind:'speed'}:r)])
    assert.throws(()=>restoreReport(legacy,list));
});
test('mixed scripts, partial Chinese words and nonverbal cues stay advisory',()=>{
  assert.deepEqual(cueLanguages('怎么 OK です','zh'),['ja','zh','en']);
  const a=['舒','服。'].map((text,i)=>({text,startMs:i*3000,endMs:i*3000+500}));
  assert.ok(sourceChecks(a,0,'zh').includes('split-word'));
  assert.equal(a.length,2);
  assert.deepEqual(['[喘息]','[物音]','啊。','…'].map(soundHint),['breath','sound','interjection','unknown']);
  const t=a.map(c=>({...c,text:'[ฟังไม่ชัด]'}));
  assert.equal(auditMeaning(a,t,'zh','id').summary.translation,2);
});
function sample(){
  const c={startMs:100,endMs:1500,text:'厉'}, t={...c,text:'[ฟังไม่ชัด]'};
  const tracks=[[c],[t]];
  const fix={cue:1,source:'行きましょう。',thai:'ไปกันเถอะ',listened:true,before:signature([100,1500,c.text,t.text])};
  return {existing:{tracks,original:[c],thai:[t]},prior:{count:1,trackSignature:signature(tracks.map(cuesToSrt)),
    issues:[{kind:'fragment',startMs:100,endMs:1500}]},audioId:'a',language:'zh',languageCode:'cmn-Hans-CN',
    durationMs:2000,checkpoint:{intervals:[[0,1600]],activity:[],audit:{requests:{},decisions:[]}},
    plan:{audioId:'a',baseline:signature(tracks),fragments:[fix]},save:async()=>{}};
}
test('verified bilingual replacement keeps timings and resumes without providers',async()=>{
  const s=sample(), out=await offlineReview(s);
  assert.match(out.thaiSrt,/ไปกันเถอะ/);
  assert.match(out.originalSrt,/00:00:00,100 --> 00:00:01,500/);
  assert.equal(out.quality.offline.providerRequests,0);
  assert.deepEqual(await offlineReview(s),out);
  s.plan.fragments[0].thai='ไป';
  await assert.rejects(offlineReview(s));
});
test('reject unconfirmed, duplicate, stale and locked corrections',async()=>{
  for(const change of [s=>s.plan.fragments[0].listened=false,s=>s.plan.fragments.push(s.plan.fragments[0]),
    s=>s.plan.fragments[0].before='',s=>s.prior.meaning={protectedCues:[1]},s=>s.plan.fragments[0].thai='[ฟังไม่ชัด]']){
    const s=sample();change(s);
    await assert.rejects(offlineReview(s),{code:'CHECKPOINT_INCOMPATIBLE'});
  }
});
