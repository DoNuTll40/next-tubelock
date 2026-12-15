import assert from 'node:assert/strict';
import test from 'node:test';
import {
  transcriptToCues,
  throttleInterjectionStreaks,
} from '../scripts/gemini-transcribe.js';
import { flattenCheckpointCues } from '../src/lib/subtitleCheckpoint.mjs';
import {
  cueDisplayUnits,
  cuesToSrt,
  fitGeneratedCueTiming,
  neededReadingMs,
  parseSrtCues,
} from '../src/lib/subtitleUtils.js';
import { normalizeSubtitleTracks } from '../src/lib/videoEditorUtils.js';
import { findActiveSubtitleCue, parseSubtitleCues } from '../src/components/player/playerUtils.js';

function transcript(words, text = '', offsetMs = 0) {
  const annotations = words.map(([text, start_offset, end_offset]) => ({
    type: 'word_info', text, start_offset, end_offset,
  }));
  return transcriptToCues({
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'text', text, annotations }] }],
  }, offsetMs);
}

test('a five-second boundary does not strand a preposition or split a repeated phrase', () => {
  // Synthetic word timings for the Thai/English example.
  const cues = transcript([
    ['สวัสดีค่ะ', 11.4, 15.7], ['City', 15.7, 16.28], ['of', 16.28, 16.56], ['Love', 16.56, 17.1],
    ['City', 17.1, 17.65], ['of', 17.65, 17.95], ['Love', 17.95, 18.51],
    ['We', 18.51, 19.04], ['are', 19.04, 19.52], ['Chonburi', 19.52, 20.58],
    ['and', 20.58, 20.88], ['then', 20.88, 21.35], ['we', 21.35, 21.68], ['are', 21.68, 22],
    ['on', 22, 22.4], ['the', 22.4, 22.72], ['tuk', 22.72, 23.2], ['-', 23.2, 23.21],
    ['tuk', 23.21, 23.7], ['station.', 23.7, 25.08],
  ]);
  assert.deepEqual(cues, [
    { startMs: 11400, endMs: 15700, text: 'สวัสดีค่ะ' },
    { startMs: 15700, endMs: 18510, text: 'City of Love City of Love' },
    { startMs: 18510, endMs: 20580, text: 'We are Chonburi' },
    { startMs: 20580, endMs: 25080, text: 'and then we are on the tuk-tuk station.' },
  ]);
});

test('uses matching transcript spacing and punctuation without trusting mismatched text', () => {
  const words = [['วัน', 0, 0.2], ['นี้', 0.2, 0.4], ['มา', 0.4, 0.7], ['แล้ว', 0.7, 1]];
  assert.equal(transcript(words, 'วันนี้ มาแล้ว!')[0].text, 'วันนี้ มาแล้ว!');
  assert.equal(transcript(words, 'วันนี้ ไปไหน!')[0].text, 'วันนี้มาแล้ว');
  const name = transcript([['Chon', 0, 1.1], ['buri', 1.1, 2.3]], 'Chonburi');
  assert.equal(name[0].text, 'Chonburi');
  const sentences = transcript([
    ['Good', 0, 1], ['morning', 1, 2.2], ['How', 2.2, 3], ['are', 3, 3.4], ['you', 3.4, 4.4],
  ], 'Good morning. How are you?');
  assert.deepEqual(sentences.map(cue => cue.text), ['Good morning.', 'How are you?']);
});

test('keeps untimed words and punctuation attached, and still rejects wholly untimed speech', () => {
  const words = [['Well,'], ['I', '0.5s', '0.7s'], ["'"], ['m', 0.7, 0.9], ['here', 1, 1.3], ['!']];
  assert.deepEqual(transcript(words, '', 900000), [
    { startMs: 900500, endMs: 901300, text: "Well, I'm here!" },
  ]);
  assert.deepEqual(transcript([['Wait-', 0, 0.3], ['Hello', 4, 5]]).map(cue => cue.text), ['Wait-', 'Hello']);
  assert.throws(() => transcript([['Hello']]), /without word timestamps/);
});

test('balances continuous speech within length and duration limits without losing the tail', () => {
  const words = Array.from({ length: 39 }, (_, i) => ['testing', i * 0.3, (i + 1) * 0.3]);
  const cues = transcript(words);
  assert.equal(cues.map(cue => cue.text).join(' '), words.map(([word]) => word).join(' '));
  for (const cue of cues) {
    assert.ok(cue.text.length <= 64);
    assert.ok(cue.endMs - cue.startMs >= 1500 && cue.endMs - cue.startMs <= 5000);
  }
});

test('extends short words into silence across checkpoints and respects the next start and audio end', () => {
  const first = transcript([['ครับ', 897, 897.12], ['ได้', 899.2, 899.2]]);
  const second = transcript([['โอเค', 0.2, 0.3]], '', 900000);
  const raw = flattenCheckpointCues({ chunks: { 1: { cues: first }, 2: { cues: second } } }, 2);
  const timed = fitGeneratedCueTiming(raw, 901000);
  assert.deepEqual(parseSrtCues(cuesToSrt(timed)), [
    { startMs: 897000, endMs: 898500, text: 'ครับ' },
    { startMs: 899200, endMs: 900200, text: 'ได้' },
    { startMs: 900200, endMs: 901000, text: 'โอเค' },
  ]);
  assert.equal(first[0].endMs, 897120);
});

test('overlapping chunk boundaries keep both texts and end before the next line', () => {
  const timed = fitGeneratedCueTiming([
    { startMs: 899200, endMs: 900100, text: 'Wait.' },
    { startMs: 900020, endMs: 900050, text: 'Are' },
    { startMs: 900000, endMs: 900900, text: 'you OK?' },
  ]);
  assert.deepEqual(timed, [
    { startMs: 899200, endMs: 900000, text: 'Wait.' },
    { startMs: 900000, endMs: 901500, text: 'Are you OK?' },
  ]);
});

test('legacy automatic SRT and VTT stay readable in playback while manual timings are preserved', () => {
  const srt = cuesToSrt([
    { startMs: 1000, endMs: 1120, text: 'ครับ' },
    { startMs: 3000, endMs: 5200, text: 'สวัสดี' },
  ]);
  const tracks = normalizeSubtitleTracks([{ srt, isOriginal: true }, { srt, isAutoTranslate: true }, { srt }]);
  for (const track of tracks.slice(0, 2)) {
    for (const raw of [track.srt, track.vtt]) {
      const cues = parseSubtitleCues(raw, track);
      assert.equal(findActiveSubtitleCue(cues, 2.4)?.text, 'ครับ');
      assert.equal(findActiveSubtitleCue(cues, 2.6), null);
      assert.equal(findActiveSubtitleCue(cues, 3)?.text, 'สวัสดี');
      assert.equal(cues[1].end, 5.2);
    }
  }
  assert.equal(findActiveSubtitleCue(parseSubtitleCues(srt, tracks[2]), 2.4), null);
});

test('clamps stretched final-syllable silence offsets so Japanese replies stay intact and do not linger', () => {
  const cues = fitGeneratedCueTiming(transcript([
    ['え。', 0, 5.76],
    ['は', 5.76, 5.88],
    ['い。', 5.88, 10.8],
    ['う', 10.8, 10.92],
    ['ん。', 10.92, 23.28],
  ]));
  assert.deepEqual(cues, [
    { startMs: 0, endMs: 1500, text: 'え。' },
    { startMs: 5760, endMs: 7260, text: 'はい。' },
    { startMs: 10800, endMs: 12300, text: 'うん。' },
  ]);
});

test('keeps Japanese inflections intact and breaks cleanly at sentence punctuation instead of mid-word', () => {
  const cues = transcript([
    ['本当に、', 0, 0.9], ['おめでとう', 0.9, 1.5], ['ご', 1.5, 1.65], ['ざ', 1.65, 1.8], ['い', 1.8, 1.95], ['ます。', 1.95, 2.3],
    ['おめでとう', 2.3, 3.0], ['ござい', 3.0, 3.5], ['ます', 3.5, 3.8], ['って', 3.8, 4.0], ['なん', 4.0, 4.3], ['ですか?', 4.3, 4.7],
    ['今までの', 4.7, 5.2], ['人生', 5.2, 5.6], ['で', 5.6, 5.75], ['なか', 5.75, 6.0], ['っ', 6.0, 6.1], ['た', 6.1, 6.25], ['ので', 6.25, 6.6],
  ]);
  assert.deepEqual(cues.map((cue) => cue.text), [
    '本当に、おめでとうございます。',
    'おめでとうございますってなんですか?',
    '今までの人生でなかったので',
  ]);
});

test('respects CJK display-unit limits by splitting dense 60-char Japanese speech into readable cues', () => {
  const cues = transcript([
    ['はい。', 0, 0.2], ['で、', 0.2, 0.35], ['1回', 0.35, 0.55], ['試して', 0.55, 0.85], ['みない', 0.85, 1.1],
    ['っていう', 1.1, 1.3], ['提案を', 1.3, 1.55], ['したら', 1.55, 1.75], ['はい。', 1.75, 1.9],
    ['ね。', 1.9, 2.0], ['うんとは', 2.0, 2.2], ['言わなかったけど、', 2.2, 2.45],
    ['今日ここに', 2.45, 2.6], ['来てくれてる', 2.6, 2.72], ['ってことは', 2.72, 2.78], ['はい。', 2.78, 2.82],
  ]);
  assert.ok(cues.length >= 2);
  for (const cue of cues) {
    assert.ok(cueDisplayUnits(cue.text) <= 64, `cue exceeded CJK unit budget: ${cue.text}`);
  }
  const joined = cues.map((cue) => cue.text.replace(/\s+/g, '')).join('');
  assert.equal(joined, 'はい。で、1回試してみないっていう提案をしたらはい。ね。うんとは言わなかったけど、今日ここに来てくれてるってことははい。');
});

test('collapses stalled hallucination loops while preserving every embedded spoken sentence and lexical emphasis', () => {
  const stalledTokens = [
    ...Array.from({ length: 11 }, () => ['あ。', 0.1, 0.2]),
    ['出してください。', 0.1, 0.2],
    ...Array.from({ length: 20 }, () => ['あ。', 0.1, 0.2]),
    ['うん。', 0.1, 0.2], ['うん。', 0.1, 0.2], ['あ。', 0.1, 0.2], ['うん。', 0.1, 0.2],
    ...Array.from({ length: 24 }, () => ['あ。', 0.1, 0.2]),
    ['いっちゃった。', 0.1, 0.2],
    ...Array.from({ length: 3 }, () => ['あ。', 0.1, 0.2]),
    ['まんこ出して。', 0.1, 0.2], ['冷やしてごらん。', 0.1, 0.2],
    ['あ。', 0.1, 0.2], ['あ。', 0.1, 0.2],
    ['あ。', 2.26, 2.5],
  ];
  const cues = fitGeneratedCueTiming(transcript(stalledTokens));
  assert.ok(cues.length >= 2);
  for (const cue of cues) {
    assert.ok(cueDisplayUnits(cue.text) <= 64, `stalled cue overflowed: ${cue.text}`);
    assert.doesNotMatch(cue.text, /(?:あ。\s*){3,}/);
  }
  const combined = cues.map((cue) => cue.text).join(' ');
  assert.match(combined, /出してください。/);
  assert.match(combined, /いっちゃった。/);
  assert.match(combined, /まんこ出して。/);
  assert.match(combined, /冷やしてごらん。/);

  // Real lexical emphasis (#202 and #1419) must never be collapsed.
  const emphasis = transcript([
    ['私を追ってるのか。', 0, 1.0],
    ['そうそうそうそうそう。', 1.0, 2.2],
    ['なるほどね。', 2.2, 3.2],
    ['行く、', 5.0, 5.4], ['行く、', 5.4, 5.8], ['行く。', 5.8, 6.3],
  ]);
  const emphasisJoined = emphasis.map((cue) => cue.text).join(' ');
  assert.match(emphasisJoined, /そうそうそうそうそう。/);
  assert.match(emphasisJoined, /行く、行く、行く。/);
});

test('paces uninterrupted pure-interjection streaks without dropping conversational replies', () => {
  const streak20 = Array.from({ length: 20 }, (_, i) => ['ああ。', i, i + 0.25]);
  const paced = transcript(streak20);
  assert.equal(paced.length, 5);
  for (let i = 2; i < paced.length; i++) {
    assert.ok(paced[i].startMs - paced[i - 1].startMs >= 4500);
  }
  // Cross-chunk re-application must be idempotent.
  assert.deepEqual(throttleInterjectionStreaks(paced), paced);

  const interleaved = transcript([
    ['大丈夫?', 0, 0.8], ['うん。', 1.6, 1.9],
    ['痛くない?', 3.0, 3.8], ['うん。', 4.6, 4.9],
    ['よかった。', 6.0, 6.8], ['ああ。', 7.6, 7.9],
  ]);
  assert.equal(interleaved.length, 6);
  assert.deepEqual(interleaved.map((cue) => cue.text), [
    '大丈夫?', 'うん。', '痛くない?', 'うん。', 'よかった。', 'ああ。',
  ]);
});

test('extends longer cues into available silence based on reading speed while capping hang time', () => {
  const longText = '分かりやすく言うと何て言うんですか?';
  assert.ok(neededReadingMs(longText) > 2500);
  const timed = fitGeneratedCueTiming([
    { startMs: 1000, endMs: 2500, text: longText },
    { startMs: 8100, endMs: 9000, text: 'はい。' },
  ]);
  assert.equal(timed[0].startMs, 1000);
  assert.equal(timed[0].endMs, 1000 + neededReadingMs(longText));
  assert.equal(timed[1].endMs, 9600);
});
