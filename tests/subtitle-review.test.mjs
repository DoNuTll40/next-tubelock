import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewGroups, targetsFrom, checkTiming, protectCoverage, cleanGloss, untranslated, reviewSummary } from '../scripts/subtitle-review.mjs';
import { recoverSpeech, verifiedCues, readingKey } from '../scripts/recover-speech.mjs';

const cue = (startMs,endMs,text) => ({startMs,endMs,text});
const warning = (startMs,endMs) => ({kind:'activity',startMs,endMs});
const windows = [[672,1408],[27108,36352],[39712,48992],[57180,58880],[66144,69824],[71904,72640],[75392,77600],[84160,84672],[93398,101440],[105568,120000],[122272,126496],[128928,137824],[142560,143072],[148388,149856],[152864,155380],[157472,158500],[179980,180620],[188000,189720],[190600,191100],[193754,198976],[207872,211200],[231640,233408],[236880,248672],[262080,269080],[273346,291936],[303864,306720],[310880,312224],[320040,322732],[337888,341612]];
const targets = windows.map(x=>warning(...x));
const logger = { log:async()=>{} };

test('all 29 #997 targets are visited once without replaying empty attempts after restart', async () => {
  let calls = 0;
  const groups = reviewGroups(targets,windows,[],[],385000);
  assert.equal(new Set(groups.map(g=>g.target)).size,29);
  assert.ok(groups.every(g=>g.end-g.start<=6400 && g.start>=targets[g.target-1].startMs && g.end<=targets[g.target-1].endMs));
  const durable = {};
  const run = checkpoint=>recoverSpeech({checkpoint,targets,intervals:windows,cues:[],durationMs:385000,
    logger, languageCode:'ja-JP', save:async()=>Object.assign(durable,structuredClone(checkpoint)),
    listenOverride:async()=>{ calls++; return []; }});
  await run({activity:[], audioId:'997'});
  assert.equal(calls,groups.length);
  assert.equal(durable.audit.decisions.length,groups.length);
  assert.ok(durable.audit.decisions.every(d=>d.reasons.empty===1));
  await run(structuredClone(durable));
  await run({activity:[],audioId:'997',audit:{requests:durable.audit.requests,decisions:[]}});
  assert.equal(calls,groups.length);
  assert.equal(reviewSummary(targets,[]).length,29);
});

test('review fails closed for stale, out-of-range, incomplete and overlapping warnings', () => {
  for(const list of [[],[warning(1,500),warning(200,700)],[warning(0,5010)],[warning(-1,10)],[warning(3000,4100)]]) {
    assert.throws(()=>reviewGroups(list,[],[],[cue(4000,4500,'A')],5000),{code:'CHECKPOINT_INCOMPATIBLE'});
  }
  assert.throws(()=>targetsFrom({quality:{count:2,issues:[warning(1,10)]}}));
  assert.deepEqual(targetsFrom({reviewTargets:[{endMs:400,startMs:100,kind:'activity'}]}),[warning(100,400)]);
});

test('kana equivalents need acoustic agreement and cannot alter numbers, negation or timing', () => {
  const group = {target:1,start:1000,end:2500,spans:[[1000,1800]]};
  const a=cue(1010,1790,'アリガトウ。'), b=cue(1010,1790,'ありがとう');
  assert.equal(readingKey(a.text),readingKey(b.text));
  assert.deepEqual(verifiedCues(group,[a],[b]),[a]);
  assert.deepEqual(verifiedCues(group,[a],[cue(1010,1300,'あり'),cue(1350,1790,'がとう')]),[a]);
  assert.notEqual(readingKey('ビール'),readingKey('ビル'));
  assert.deepEqual(verifiedCues({...group,target:undefined},[a],[b]),[]);
  for(const [x,y] of [['行く','行かない'],['25','26'],['いいいい','いいいい']]){
    assert.deepEqual(verifiedCues(group,[{...a,text:x}],[{...b,text:y}]),[]);
  }
  const reasons=[];
  assert.deepEqual(verifiedCues(group,[a],[{...b,startMs:1750}],x=>reasons.push(x)),[]);
  assert.deepEqual(reasons,['timing']);
  assert.deepEqual(verifiedCues({...group,spans:[]},[a],[b]),[]);
});

test('retain only a complete shared Japanese sentence at aligned #997 boundaries', () => {
  const g = { target:15, language:'ja-JP',start:152864,end:155380,spans:[[152864,153792],[154144,154560],[155072,155380]] };
  const a = cue(152874,155714,'気持ちいい。めっちゃ');
  const b = cue(152854,155214,'気持ちいい。');
  assert.deepEqual(verifiedCues(g,[a],[b]),[cue(152874,155214,b.text)]);
  for(const other of [{...b,startMs:153400},{...b,text:'気持ちいい？'},{...b,text:'気持ちいいけど。'}]) {
    assert.deepEqual(verifiedCues(g,[a],[other]),[]);
  }
  assert.deepEqual(verifiedCues({...g,language:'zh'},[a],[b]),[]);
  const tail = { target:12, language:'ja-JP',start:132000,end:134144,spans:[[132000,134144]] };
  const c=cue(132428,133788,'うしよう。どうしよう。'), d=cue(132598,133758,'ばいよ。どうしよう。');
  assert.deepEqual(verifiedCues(tail,[c],[d]),[cue(132598,133758,'どうしよう。')]);
  assert.deepEqual(verifiedCues(tail,[c],[{...d,text:'ばいよ。どうしようかな。'}]),[]);
  const questions = { target:25, language:'ja-JP',start:273346,end:278946,spans:[[273346,278946]] };
  const short=cue(275946,277026,'いける? 大丈夫?');
  const long=cue(275336,277536,'丈夫? いける? いける? 大丈夫? ゆっくりでいいよ。');
  assert.deepEqual(verifiedCues(questions,[short],[long]),[short]);
  assert.deepEqual(verifiedCues(questions,[short],[{...long,text:'いける? 違う。 大丈夫?'}]),[]);
});

test('checkpoint survives quota interruption, stores rejection cause and raw evidence and reuses only identical audio', async () => {
  const calls = [];
  let durable;
  async function run(checkpoint){
    return recoverSpeech({checkpoint,targets:[warning(1000,2000)],intervals:[[1000,2000]],durationMs:4000,cues:[],
      logger,languageCode:'ja',save:async()=>{durable=structuredClone(checkpoint);},
      listenOverride:async(g,gain)=>{
        calls.push(gain);
        if(calls.length===2) throw Object.assign(Error('quota'),{httpStatus:429});
        return [cue(1050,1960,gain?'いいえ':'はい')];
      }});
  }
  await assert.rejects(run({activity:[],audioId:'original'}),{httpStatus:429});
  assert.deepEqual(await run(durable),[]);
  assert.deepEqual(calls,[0,9,9]);
  assert.equal(durable.audit.decisions[0].reasons.disagreement,1);
  assert.equal(Object.keys(durable.audit.requests).length,2);
  await run({activity:[],audioId:'other',audit:{requests:durable.audit.requests,decisions:[]}});
  assert.deepEqual(calls,[0,9,9,0,9]);
});

test('readability repair of #65 respects both timelines, next cue and unsupported gaps', () => {
  const a = [cue(336612,336992,'とても長い言葉が途中で切れてしまう'),cue(341612,343932,'はい')];
  const b = [cue(336612,336992,'ประโยคยาวจนไม่สามารถอ่านได้ทันเวลา'),cue(341612,343932,'ค่ะ')];
  const spans = [[322112,336672],[337888,342336]];
  const locked = checkTiming(a,b,spans,385000,()=>false);
  assert.equal(locked.issues[0].kind,'speed');
  assert.equal(a[0].endMs,336992);
  const fixed = checkTiming(a,b,spans,385000,()=>true);
  assert.equal(fixed.changes.length,1);
  assert.ok(a[0].endMs>338000 && a[0].endMs<=341612 && a[0].endMs===b[0].endMs);
  assert.equal(checkTiming(a,b,[],385000,()=>true).issues[0].kind,'timing');
});

test('preserve supported bilingual pairs and flag unsupported old lines without injecting guesses', () => {
  const old = {original:[cue(0,1200,'はい'),cue(3000,4500,'すごい'),cue(5000,6500,'またね')],
    thai:[cue(0,1200,'ค่ะ'),cue(3000,4500,'สุดยอด'),cue(5000,6500,'ไว้เจอกัน')]};
  const a=[cue(250,1000,'はい。')], b=[cue(250,1000,'ครับ')];
  const result=protectCoverage(old,a,b,[[0,1200],[3200,4400]],8000,'ja');
  assert.deepEqual(result.restored,[2]);
  assert.equal(result.issues[0].kind,'lost');
  assert.equal(b[1].text,'สุดยอด');
  assert.equal(b[0].text,'ครับ');
  assert.deepEqual(a.map(c=>c.startMs),b.map(c=>c.startMs));
});

test('detect mixed script inside a Thai cue, keeping the explicit Thai gloss of #80', () => {
  const original='수고하셨습니다 (เหนื่อยหน่อยนะ)';
  assert.ok(untranslated(original));
  assert.equal(cleanGloss(original),'เหนื่อยหน่อยนะ');
  assert.ok(!untranslated('เปิด WiFi เลย'));
  assert.ok(untranslated('สวัสดี こんにちは'));
  assert.equal(cleanGloss('ขอบคุณ ありがとう (ค่ะ)'),'ขอบคุณ ありがとう (ค่ะ)');
});
