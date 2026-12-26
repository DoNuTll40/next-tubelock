import test from 'node:test';
import assert from 'node:assert/strict';
import { activityProbes, recoveryPlan, recoverGroup } from '../scripts/recover-speech.mjs';
import { balanceThaiWords, joinJapaneseWords, reconcileRepairs, reviewTracks, splitThaiIndexes, suspectAt } from '../scripts/subtitle-quality.mjs';

const cue = (startMs,endMs,text) => ({startMs,endMs,text});
const source = [
  cue(2712,2952,'うん。'), cue(3592,5024,'気'), cue(13428,14928,'ち'),
  cue(17532,18152,'すごい。'), cue(18347,19847,'い'), cue(19927,21027,'宝'),
];
const translations = () => source.map((c,i) => ({...c,text:['อือ','ความ','รู้สึก','สุดยอด','สม','บัติ'][i]}));

test('#997 detects split pairs across pauses and only masks new, unverified translations', () => {
  const thai = translations();
  assert.deepEqual([...splitThaiIndexes(source,thai,'ja')],[1,2,4,5]);
  assert.equal(reviewTracks(source,thai,30000,'ja',[],new Set()).count,4);
  assert.deepEqual(thai,translations());
  reviewTracks(source,thai,30000,'ja',[],new Set(thai));
  assert.deepEqual(thai.map(c=>c.text),['อือ','[ฟังไม่ชัด]','[ฟังไม่ชัด]','สุดยอด','[ฟังไม่ชัด]','[ฟังไม่ชัด]']);
});

test('short standalone words, replies and non-Japanese transcripts are protected', () => {
  for (const text of ['え','えっ','うん','はい','ん','あ','そう','木','行く','い？','いい']) {
    assert.equal(suspectAt([cue(0,500,text)],0,'ja-JP'),false);
  }
  assert.equal(suspectAt(source,1,'zh'),false);
  assert.equal(suspectAt(source,2,'ko'),false);
  assert.equal(suspectAt(source,1,'ja-JP'),true);
});

test('confirmed repair must overlap a fragment and cannot replace protected neighbours', () => {
  const full = cue(3620,4890,'気持ちいい');
  const result = reconcileRepairs(source,[full,cue(13428,14928,'い'),cue(17550,19900,'違う')],'ja',true);
  assert.deepEqual(result.added,[full]);
  assert.deepEqual([...result.removed],[1]);
  assert.ok(result.kept.includes(source[2]));
});

test('#997 acoustic windows are independent of Silero and never overlap covered lines', async () => {
  const vad = [[92960,93248],[142560,143072]];
  const cues = [cue(92348,93248,'あなた'),cue(142400,143392,'はい。')];
  const windows = activityProbes([[92000,100000],[105568,120000],[122272,126496],[128928,137824]],vad,cues,385000);
  assert.equal(windows.length,4);
  assert.equal(windows[0].start,93248);
  assert.deepEqual(recoveryPlan(vad,cues,385000,'ja',true,windows),windows);
  const word = cue(95000,96700,'大丈夫？');
  for (const [results,want] of [
    [[[word],[word]],[word]], [[[word],[]],[]],
    [[[word],[{...word,startMs:95900}]],[]],
    [[[word],[{...word,text:'違う'}]],[]],
    [[[word],[word]].map(() => [{...word,text:'ああ。'}]),[]],
  ]) {
    assert.deepEqual(await recoverGroup(windows[0],async () => results.shift()),want);
    assert.equal(results.length,0);
  }
});

test('probe budget, window length, short clips and silence', () => {
  assert.deepEqual(activityProbes([],[],[],90000),[]);
  assert.equal(activityProbes([[0,2000]],[],[],3000).length,1);
  const windows = activityProbes([[0,3600000]],[],[],3600000);
  assert.ok(windows.every(g=>g.end-g.start <= 24000));
  assert.equal(recoveryPlan([],[],3600000,'en',false,windows).length,24);
  assert.deepEqual(activityProbes([[0,5000]],[[0,5000]],[],5000),[]);
});

test('join only one Japanese dictionary word within the cue limit, without bridging other speech', () => {
  const a = cue(4423,5024,'気持'), b = cue(6854,7968,'ちいい。');
  const c = cue(183540,185040,'初'), d = cue(186500,188000,'めて。');
  assert.deepEqual(joinJapaneseWords([a,b,c,d],'ja'), {
    cues:[cue(4423,7968,'気持ちいい。'),cue(183540,188000,'初めて。')], pairs:[0,2],
  });
  for (const list of [
    [a,cue(5100,6200,'はい。'),b], [a,{...b,endMs:10000}], [a,{...b,startMs:7500}],
    [{...a,text:'[M] 気持'},b], [a,{...b,text:'ちいい。はい'}], source,
  ]) assert.deepEqual(joinJapaneseWords(list,'ja').cues,list);
  assert.deepEqual(joinJapaneseWords([a,b],'zh').cues,[a,b]);
});

test('Thai ellipses inside a word can move only between two editable adjacent lines', () => {
  const thai = [cue(0,1500,'ขอ...'),cue(1500,3500,'...โทษนะคะ')];
  assert.equal(balanceThaiWords(thai,new Set([thai[0]])),0);
  assert.equal(balanceThaiWords(thai,new Set(thai)),1);
  assert.deepEqual(thai,[cue(0,1500,'ขอโทษ'),cue(1500,3500,'นะคะ')]);
  for (const lines of [
    [cue(0,1500,'รู้...'),cue(3500,5500,'...สึกดีจัง')],
    [cue(0,1500,'ขอ...'),cue(1500,3500,'...โทษ')],
    [cue(0,1500,'ครั้ง...'),cue(1500,2500,'ผมก็'),cue(2500,3500,'...แรก')],
  ]) assert.equal(balanceThaiWords(lines,new Set(lines)),0);
});

test('publication rejects out of bounds, overlapping or desynchronized cues', () => {
  for (const bad of [[],source.slice(1),[{...source[0],endMs:3001},...source.slice(1)]]) {
    assert.throws(()=>reviewTracks(source,bad,30000,'ja',[],new Set()));
  }
  for (const bad of [[...source,source[0]], [cue(0,31000,'x')]]) {
    assert.throws(()=>reviewTracks(bad,bad,30000,'ja',[],new Set()));
  }
});
