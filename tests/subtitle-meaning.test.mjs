import test from 'node:test';
import { dialogueWindow } from '../scripts/subtitle-meaning.mjs';
import assert from 'node:assert/strict';
import { signature } from '../scripts/subtitle-progress.mjs';
import { cuesToSrt } from '../src/lib/subtitleUtils.js';
import { auditMeaning, guardNewTranslation, guidePrompt, translationGuide, repairMeaning } from '../scripts/subtitle-meaning.mjs';

const lines=items=>items.map((text,i)=>({text,startMs:2000*i,endMs:2000*i+1800}));
const audit=(ja,th,lang='ja')=>auditMeaning(lines(ja),lines(th),lang,'audio').rows;
const stamp=(a,b)=>signature([a.startMs,a.endMs,a.text,b.text]);

test('dialogue reaches the callback but stops at a long pause',()=>{
  const a=lines(Array.from({length:14},(_,i)=>String(i)));
  assert.deepEqual(dialogueWindow(a,0,1),a.slice(1,11).map(c=>c.text));
  a[13].startMs+=8000;
  assert.deepEqual(dialogueWindow(a,13,-1),[]);
  assert.deepEqual(dialogueWindow(a,11,1),['12']);
  assert.deepEqual(dialogueWindow(a,2,-1),['0','1']);
});
test('spoken guide is opt-in for old checkpoints and fluency stays advisory',()=>{
  const a=lines(['そうか']);
  const guide=translationGuide(a,'ja');
  assert.match(guidePrompt(guide,a),/รับมุก/);
  delete guide.spoken;
  assert.doesNotMatch(guidePrompt(guide,a),/รับมุก/);
  assert.ok(audit(['そうか'],['อ๋อ อย่างนี้นี่เอง'])[0].meaning.includes('fluency'));
  assert.deepEqual(audit(['そうか'],['อ๋อ งี้เอง'])[0].meaning,[]);
  assert.ok(audit(['a','b','c'],['“เอ”','“บี”','“ซี”'])[1].meaning.includes('fluency'));
});
const tracks=(a,b)=>[cuesToSrt(a),cuesToSrt(b)];
function fixture(){
  const original=lines(['掃除てら。','はい。','ありがとう。']),thai=lines(['เลียทำความสะอาด','ค่ะ','ขอบคุณค่ะ']);
  const existing={original,thai,tracks:tracks(original,thai)};
  const plan={audioId:'audio',baseline:signature(existing.tracks),
    edits:[{cue:1,before:stamp(original[0],thai[0]),source:'掃除がてら。',listened:true,thai:'ทำความสะอาดไปด้วย'}]};
  const prior={count:0,issues:[],trackSignature:signature(existing.tracks)};
  const checkpoint={audioId:'audio',activity:[],intervals:[[0,6000]],audit:{requests:{},decisions:[]}};
  return {existing,prior,checkpoint,language:'ja',durationMs:6000,plan,save:async()=>{}};
}

test('particle loss, fragments across turns and unsupported added actions are distinct',()=>{
  const [a,b,c,,e]=audit(['掃除を箱をする','掃除てら。','初','俺も','めて。'],
    ['เลียทำความสะอาด','ดูดทำความสะอาด','ครั้ง...','ผมก็','...แรก']);
  assert.ok(a.original.includes('particle') && a.meaning.includes('action'));
  assert.ok(b.original.includes('particle') && b.meaning.includes('action'));
  assert.ok(c.original.includes('split-word') && e.original.includes('boundary'));
  assert.deepEqual(audit(['舐めて掃除する','すいません。'],['เลียให้สะอาด','ขอโทษค่ะ']).map(x=>x.meaning),[[],[]]);
});

test('clip glossary and preflight checks retain speaker and distinguish context from text',()=>{
  const ja=lines(['[M] 掃除てら。','[F] 初めて。']);
  const guide=translationGuide(ja,'ja');
  assert.match(guidePrompt(guide,ja),/particle/);
  assert.doesNotMatch(guidePrompt(guide,[ja[1]]),/particle/);
  assert.ok(guide.glossary.some(([key])=>key==='掃除'));
  assert.ok(!guide.glossary.some(([key])=>key==='知ってる'));
  assert.equal(guidePrompt(undefined,ja),'');
  assert.ok(audit(['[M] はい。'],['ค่ะ'])[0].meaning.includes('speaker'));
  assert.ok(audit(['Do not clean it?'],['ทำความสะอาด 3 ครั้ง'],'en')[0].meaning.includes('negative'));
  assert.ok(audit(['Do not clean it?'],['ทำความสะอาด 3 ครั้ง'],'en')[0].meaning.includes('number'));
});

test('guard only blocks supported high-risk mismatches, keeping a previous translation',()=>{
  const src={text:'掃除する。'},bad={text:'เลียให้สะอาด'};
  assert.equal(guardNewTranslation(src,bad,'ja'),'[รอตรวจคำแปล]');
  assert.equal(guardNewTranslation(src,bad,'ja',{text:'ล้างให้สะอาด'}),'ล้างให้สะอาด');
  assert.equal(guardNewTranslation({text:'舐めて掃除する'},bad,'ja'),bad.text);
  assert.equal(guardNewTranslation({text:'clean'},bad,'en'),'[รอตรวจคำแปล]');
  assert.equal(guardNewTranslation(src,bad,'ko'),bad.text);
  assert.equal(guardNewTranslation(src,{text:'ทำความสะอาดจนเพลีย'},'ja'),'ทำความสะอาดจนเพลีย');
  assert.equal(guardNewTranslation({text:'掃除機をかける'},{text:'ดูดฝุ่น'},'ja'),'ดูดฝุ่น');
});

test('context-aware cache is invalidated by speaker, language, clip or changed translations',()=>{
  const a=lines(['ありがとう。','はい。','ありがとう。']),b=lines(['ขอบคุณครับ','อืม','ขอบคุณค่ะ']);
  const cache={}, run=(lang='ja',id='x')=>auditMeaning(a,b,lang,id,cache);
  assert.equal(run().summary.count,0);
  assert.equal(run().reused,3);
  assert.equal(run('en').reused,0);
  assert.equal(run('ja','new').reused,0);
  a[1].text='[F] はい。';
  assert.equal(run().reused,0);
  b[2].text='ขอโทษ';
  const result=run();
  assert.equal(result.reused,0);
  assert.equal(result.summary.translation,2);
});

test('all 115 cues reviewed with preserved timings, no translation calls and idempotent resume',async()=>{
  const f=fixture(), {original:a,thai:b}=f.existing;
  for (let i=3;i<115;i++) {
    a.push({startMs:i*2000,endMs:i*2000+1500,text:'はい。'});
    b.push({...a[i],text:'ค่ะ'});
  }
  f.durationMs=230000;
  f.checkpoint.intervals=[[0,f.durationMs]];
  f.existing.tracks=tracks(a,b);
  f.plan.baseline=f.prior.trackSignature=signature(f.existing.tracks);
  let saved;
  f.save=async phase=>{saved=structuredClone(f.checkpoint);if(phase==='recovery')throw Error('interrupted')};
  await assert.rejects(repairMeaning(f),/interrupted/);
  const run=()=>repairMeaning({...f,checkpoint:saved,save:async()=>{}});
  const r=await run();
  assert.equal(r.quality.meaning.checked,115);
  assert.equal(r.quality.meaning.providerRequests,0);
  assert.equal(r.quality.meaning.changed,1);
  assert.equal(saved.audit.meaning.rows.length,115);
  assert.deepEqual(r,await run());
  assert.equal(a[0].text,'掃除てら。');
  assert.match(r.originalSrt,/掃除がてら/);
  assert.equal(r.thaiSrt.split(' --> ').length,116);
});

test('manual timing and text are locked against the signed prior output and stale gaps are clipped',async()=>{
  const f=fixture(), {original,thai}=f.existing;
  f.plan.reference=f.existing.tracks;
  original[1].endMs=thai[1].endMs=3950;
  thai[1].text='แก้ด้วยมือ';
  f.existing.tracks=tracks(original,thai);
  f.plan.baseline=signature(f.existing.tracks);
  f.prior.issues=[{startMs:3800,endMs:4000,kind:'activity',signalMs:200}];
  f.prior.count=1;
  const r=await repairMeaning(f);
  assert.deepEqual(r.quality.meaning.protectedCues,[2]);
  assert.match(r.thaiSrt,/แก้ด้วยมือ/);
  assert.equal(r.quality.issues[0].startMs,3950);
  delete f.checkpoint.meaningReview;
  f.plan.edits.push({cue:2,before:stamp(original[1],thai[1]),thai:'แก้ทับ'});
  await assert.rejects(repairMeaning(f),/ล็อก/);
});

test('Thai-only correction leaves the original byte-for-byte identical',async()=>{
  const f=fixture();
  delete f.plan.edits[0].source;
  const result=await repairMeaning(f);
  assert.equal(result.originalSrt,f.existing.tracks[0]);
  assert.equal(result.quality.meaning.sourceEdits,0);
});

test('stale, unsafe, repeated or unconfirmed edits cannot publish',async()=>{
  for (const change of [
    f=>f.plan.audioId='other',f=>f.plan.baseline='old',f=>f.plan.edits[0].before='wrong',
    f=>f.plan.edits[0].listened=false,f=>f.plan.edits.push(f.plan.edits[0]),
    f=>f.plan.edits[0].thai='เลียทำความสะอาด',f=>f.plan.edits[0].thai='คำแปล 日本',
    f=>f.plan.expected='wrong',f=>f.prior.trackSignature='modified',
  ]) {
    const f=fixture();change(f);
    await assert.rejects(repairMeaning(f),{code:'CHECKPOINT_INCOMPATIBLE'});
  }
});
