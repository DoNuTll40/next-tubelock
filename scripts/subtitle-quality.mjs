import { validCues } from '../src/lib/subtitleCheckpoint.mjs';

const clean = text => text.replace(/^\[[MF]\d?\]\s*/, '').trim();
export function fragment(cue, language, previous, next) {
  const text = clean(cue.text);
  if (language && !/^ja\b/i.test(language)) return false;
  // A bare kana can be an inflection. Leave short replies and punctuated
  // utterances alone. A lone kanji needs adjacent evidence of fragmentation.
  const kana = value => /^[ぁ-ゖ]$/.test(value) && !/^[あうえおんねよなさわへはまら]$/.test(value);
  return kana(text) || (/^\p{Script=Han}$/u.test(text) &&
    [previous,next].some(other => other && Math.abs(other.startMs - cue.startMs) <= 12000 &&
      kana(clean(other.text))));
}

export const suspectAt = (cues,i,language) => fragment(cues[i],language,cues[i-1],cues[i+1]);

const overlaps = (a,b) => a.startMs < b.endMs && b.startMs < a.endMs;
export function reconcileRepairs(original, candidates, language, repair) {
  if (!repair) return { kept: original, added: candidates, removed: new Set() };
  const removed = new Set();
  let cursor = 0;
  const added = [];
  for (const cue of candidates) {
    while (cursor < original.length && original[cursor].endMs <= cue.startMs) cursor++;
    const hits = [];
    for (let i = cursor; i < original.length && original[i].startMs < cue.endMs; i++) {
      if (overlaps(original[i],cue)) hits.push(i);
    }
    // A replacement must be a longer utterance verified at the same time.
    // Never stitch distant syllables or overwrite a complete neighbouring line.
    if (fragment(cue, language) || (hits.length && (
      clean(cue.text).replace(/[\s\p{P}]/gu,'').length < 2 ||
      hits.some(i => !suspectAt(original,i,language) ||
        Math.min(original[i].endMs,cue.endMs) - Math.max(original[i].startMs,cue.startMs) < 160)
    ))) continue;
    hits.forEach(i => removed.add(i));
    added.push(cue);
  }
  return { kept: original.filter((_,i) => !removed.has(i)), added, removed };
}

const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
const japanese = new Intl.Segmenter('ja', { granularity: 'word' });

// Only join two entire pieces of a single dictionary word. Run after audio
// recovery so any intervening verified utterance remains a hard boundary.
export function joinJapaneseWords(cues, language) {
  const result = [];
  const pairs = [];
  if (language !== 'ja') return { cues, pairs };
  for (let i = 0; i < cues.length; i++) {
    const a = cues[i], b = cues[i+1];
    if (b && b.startMs >= a.endMs && b.startMs - a.endMs <= 2000 &&
        b.endMs - a.startMs <= 5000 && /^[\p{Script=Han}ぁ-ゖァ-ヺー]+$/u.test(a.text) &&
        /^[ぁ-ゖァ-ヺー]+[。！？!?…]*$/.test(b.text)) {
      const text = a.text + b.text;
      const bare = text.replace(/[。！？!?…]+$/, '');
      const words = [...japanese.segment(bare)];
      if (words.length === 1 && words[0].isWordLike && bare.length >= 3 &&
          !/^(?:あ|う|え|ん|はい|いい|そう|ね|よ|いや|うん)$/.test(a.text)) {
        pairs.push(i);
        result.push({ ...a, endMs: b.endMs, text });
        i++;
        continue;
      }
    }
    result.push(a);
  }
  return { cues: result, pairs };
}

export function splitThaiIndexes(source, thai, language) {
  const indexes = new Set();
  for (let i = 1; i < source.length; i++) {
    const a = thai[i-1].text.trim(), b = thai[i].text.trim();
    if (!/^[ก-๙]{1,6}$/.test(a) || !/^[ก-๙]{1,8}$/.test(b)) continue;
    const suspect = suspectAt(source,i-1,language) && suspectAt(source,i,language);
    if ((suspect && (a === 'ความ' || [...segmenter.segment(a+b)].length === 1)) ||
        /^[ะัาำิ-ฺ็-๎]/.test(b)) {
      indexes.add(i-1);
      indexes.add(i);
    }
  }
  return indexes;
}

// A translator may insert ellipses inside a word even with correct cue IDs.
// Keep both timings and all letters. Only move a boundary if both cues remain
// nonempty and the first complete word fits the original display interval.
export function balanceThaiWords(thai, editable) {
  let changed = 0;
  for (let i = 1; i < thai.length; i++) {
    const a = thai[i-1], b = thai[i];
    if (!editable.has(a) || !editable.has(b) || b.startMs - a.endMs > 700) continue;
    const left = a.text.match(/^([ก-๙]+)(?:\.{3}|…)$/)?.[1];
    const right = b.text.match(/^(?:\.{3}|…)([ก-๙]+)$/)?.[1];
    if (!left || !right) continue;
    const combined = left + right;
    const [first,second] = segmenter.segment(combined);
    if (!second || first.segment.length <= left.length ||
        a.endMs - a.startMs < first.segment.length * 90) continue;
    a.text = first.segment;
    b.text = combined.slice(second.index);
    changed++;
  }
  return changed;
}

export function reviewTracks(source, thai, durationMs, language, probes, editable) {
  if (!validCues(source,0,durationMs) || !validCues(thai,0,durationMs) || source.length !== thai.length ||
      source.some((c,i) => c.startMs !== thai[i].startMs || c.endMs !== thai[i].endMs ||
        (i && c.startMs < source[i-1].endMs))) throw Error('เวลาในแทร็กซับซ้อนกันหรือไม่ตรงกัน');
  const issues = [];
  const balanced = balanceThaiWords(thai, editable);
  const note = (kind, startMs, endMs) => issues.push({ kind, startMs, endMs });
  const split = splitThaiIndexes(source, thai, language);
  source.forEach((cue,i) => {
    if (split.has(i)) {
      note('split',cue.startMs,cue.endMs);
      if (editable.has(thai[i])) thai[i].text = '[ฟังไม่ชัด]';
    } else if (suspectAt(source,i,language) || thai[i].text.includes('[ฟังไม่ชัด]')) {
      note('fragment',cue.startMs,cue.endMs);
    }
  });
  let index = 0;
  for (const g of probes) {
    while (index < source.length && source[index].endMs <= g.start) index++;
    let from = g.start;
    for (let i = index; i <= source.length; i++) {
      const end = Math.min(g.end, source[i]?.startMs ?? durationMs);
      if (g.spans.reduce((sum,[a,b]) => sum + Math.max(0, Math.min(b,end)-Math.max(a,from)), 0) >= 480) {
        note('activity',from,end);
      }
      if (end >= g.end) break;
      from = source[i].endMs;
    }
  }
  issues.sort((a,b) => a.startMs-b.startMs);
  return { count: issues.length, issues: issues.slice(0,100), balanced };
}
