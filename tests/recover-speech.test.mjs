import test from 'node:test';
import assert from 'node:assert/strict';
import { speechGaps, verifiedCues, readGeneratedTrack, recoverGroup } from '../scripts/recover-speech.mjs';

const spans = [[176672,176992],[178560,178848],[179392,180448],[182400,183872],[184224,184960]];
const original = [{ startMs: 170708, endMs: 172208 }, { startMs: 198620, endMs: 201620 }];
const [group] = speechGaps(spans, original, 210000);

const a = { startMs: 178560, endMs: 180608, text: 'ちょっと親友だからさ。' };
const b = { startMs: 182400, endMs: 184532, text: 'ちょっと今取り持ってるじゃん。' };

test('retry partial matches and stop when both #990 cues are confirmed', async () => {
  const passes = [[a,b], [a], [a,b]];
  const stats = [];
  const result = await recoverGroup(group, async () => passes.shift(), s => stats.push(s.accepted));
  assert.deepEqual(stats, [0,1,2]);
  assert.deepEqual(result, [a,b]);
});

test('an empty first response and conflicting second response do not prevent consensus', async () => {
  const passes = [[], [{...a, text:'wrong'}], [a,b], [a,b]];
  assert.deepEqual(await recoverGroup(group, async () => passes.shift()), [a,b]);
});

test('bound retries and never accept a single unconfirmed or silent cue', async () => {
  let calls = 0;
  const silent = { startMs: 191133, endMs: 194117, text: 'ghost' };
  const result = await recoverGroup(group, async () => [silent, {...a, text: String(++calls)}]);
  assert.equal(calls,4);
  assert.deepEqual(result,[]);
});

test('later service failure preserves verified cues', async () => {
  const verified = [];
  await assert.rejects(recoverGroup(group, async (_,gain) => {
    if (gain === 20) throw Error('offline');
    return [a];
  }, undefined, verified), /offline/);
  assert.deepEqual(verified,[a]);
});

test('only retry uncovered speech, excluding silence and covered intervals', () => {
  assert.deepEqual(speechGaps([], original, 210000), []);
  assert.deepEqual(speechGaps([[171000,172000]], original, 210000), []);
  assert.deepEqual(group.spans, spans);
  const split = speechGaps([[169000,174000]], original, 210000);
  assert.deepEqual(split.map(g => [g.start,g.end]), [[169000,170708],[172208,174000]]);
});

test('require agreement and speech overlap for #990, independent of language', () => {
  for (const text of ['ちょっと親友だからさ', 'เสียงเบา', 'hello', 'أهلاً', '你好']) {
    const a = { startMs: 178522, endMs: 182002, text };
    const b = { startMs: 178492, endMs: 181392, text: text + '。' };
    assert.deepEqual(verifiedCues(group,[a],[b]), [{ ...a, startMs: 178560, endMs: 180608 }]);
    assert.deepEqual(verifiedCues(group,[a],[{ ...b, text: 'different' }]), []);
    assert.deepEqual(verifiedCues(group,[a],[]), []);
    const silent = { ...a, startMs: 191133, endMs: 194117 };
    assert.deepEqual(verifiedCues(group,[silent],[silent]), []);
  }
});

test('repair mode keeps sub-200ms timings and multiline text intact', () => {
  assert.deepEqual(readGeneratedTrack('1\n00:00:00,000 --> 00:00:00,120\nA\nB'), [
    { startMs: 0, endMs: 120, text: 'A\nB' },
  ]);
});
