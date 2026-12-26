import { isDailyQuotaExceeded, parseRetryAfterSeconds } from '../src/lib/subtitleCheckpoint.mjs';
import { cueDisplayUnits, MIN_GENERATED_CUE_MS } from '../src/lib/subtitleUtils.js';

const API = 'https://generativelanguage.googleapis.com';
export const TRANSCRIBE_MODEL = 'gemini-transcribe-1';

const NO_SPACE_SCRIPT_END = /[\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]$/;
const NO_SPACE_SCRIPT_START = /^[\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/;
const JP_SCRIPT_RE = /[\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/;
const JP_SCRIPT_END = /[\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]$/;
const JP_SCRIPT_START = /^[\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/;
const THAI_SCRIPT_RE = /[\u0E00-\u0E7F]/;

const SENTENCE_END_RE = /[.!?。！？…]["'”’」』)]?$/;
const CLAUSE_PUNCT_END_RE = /[,;:，、]["'”’」』)]?$/;

// Non-lexical vocalizations/moans only — intentionally excludes lexical replies
// like はい, いい, え/えっ, そう, 行く so conversational meaning is never collapsed.
const NON_LEXICAL_INTERJECTION_ATOM =
  '(?:[あぁアァ][あぁーっァッー]*|[んン][んーっンッー]*|[うぅウゥ][んーっンッー]+|[はハ][ぁあーァアー]+|[ふフ][ぅうーゥウー]+)';
const PURE_INTERJECTION_TOKEN_RE = new RegExp(
  `^${NON_LEXICAL_INTERJECTION_ATOM}[。、！？!?.,…・]*$`
);
const PURE_INTERJECTION_CUE_RE = new RegExp(
  `^(?:${NON_LEXICAL_INTERJECTION_ATOM}(?:[。、！？!?.,…・\\s]+|$))+$`
);

// Japanese bound inflectional tails, auxiliaries, and particles that should stay
// attached to the preceding stem/noun rather than starting a new subtitle cue.
const JP_SMALL_OR_BOUND_START_RE = /^[ぁぃぅぇぉっゃゅょゎんァィゥェォッャュョヮンー]/;
const JP_DANGLING_END_RE = /[っッ]$/;
const JP_SINGLE_HIRAGANA_RE = /^[\u3041-\u3096]$/;
const JP_CONTINUATION_TAIL_RE =
  /^(?:ます|まし|ませ|です|でし|だっ|った|って|たら|たり|ない|なく|なっ|れる|られ|かれ|がれ|され|たれ|なれ|ばれ|まれ|われ|せる|させ|ちゃう|ちゃっ|じゃう|じゃっ|てる|てい|てた|でる|でい|でた|ござい|しま|しい|しく|かっ|けれ|ので|のに|けど|けれど|から|まで|より|とか|っていう|という|かな|よね|だね|だよ|ですよ|ですね|ますね|ますよ|ました|でした|ません|じゃない|だけど|ですが|ますが|てく|てき|てみ|てお|てあ|てしま)/;
const JP_CLAUSE_PARTICLE_END_RE = /(?:けど|けれど|ので|のに|から|って|ですが|ますが|だけど)$/;

const segmenterCache = new Map();
function getWordSegmenter(locale) {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return null;
  if (!segmenterCache.has(locale)) {
    segmenterCache.set(locale, new Intl.Segmenter(locale, { granularity: 'word' }));
  }
  return segmenterCache.get(locale);
}

export function isPureInterjectionCue(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return PURE_INTERJECTION_CUE_RE.test(trimmed);
}

/**
 * Pace long uninterrupted streaks of pure non-lexical vocalizations/moans so subtitles
 * remain faithful to audio without flashing dozens of identical cues every second.
 * Standalone conversational interjections (streak <= keepLeading) are always preserved.
 */
export function throttleInterjectionStreaks(
  cues,
  { keepLeading = 2, minGapMs = 4500 } = {}
) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const kept = [];
  let streak = 0;
  let lastKeptStartMs = -Infinity;

  for (const cue of cues) {
    if (!isPureInterjectionCue(cue?.text)) {
      streak = 0;
      lastKeptStartMs = -Infinity;
      kept.push(cue);
      continue;
    }

    streak += 1;
    if (streak <= keepLeading) {
      kept.push(cue);
      lastKeptStartMs = cue.startMs;
      continue;
    }

    if (cue.startMs - lastKeptStartMs >= minGapMs) {
      kept.push(cue);
      lastKeptStartMs = cue.startMs;
    }
  }
  return kept;
}

/**
 * Collapse hallucinated runs of >= 3 consecutive pure non-lexical interjections inside
 * a single text string (e.g. "あ。 あ。 あ。 × 40") down to at most 2, while preserving
 * all surrounding spoken sentences and lexical emphasis (e.g. "そうそうそうそうそう").
 */
export function collapseInterjectionRepeatsInText(text, maxConsecutive = 2) {
  const raw = String(text || '');
  if (!raw || !JP_SCRIPT_RE.test(raw)) return raw;

  // Split into punctuated/whitespace chunks while remembering original separators.
  const parts = raw.match(/[^\s。！？!?…]+[。！？!?…]*|\s+/g);
  if (!parts || parts.length < 3) return raw;

  let out = '';
  let pendingSep = '';
  let interjRun = 0;
  let collapsed = false;

  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      pendingSep = part;
      continue;
    }
    if (PURE_INTERJECTION_TOKEN_RE.test(part)) {
      interjRun += 1;
      if (interjRun <= maxConsecutive) {
        out += (out ? pendingSep : '') + part;
      } else {
        collapsed = true;
      }
      pendingSep = '';
      continue;
    }
    interjRun = 0;
    out += (out ? pendingSep : '') + part;
    pendingSep = '';
  }

  return collapsed ? out.trim() : raw;
}

function clampRawWordDurationMs(text, rawDurMs) {
  if (rawDurMs <= 0) return 0;
  const clean = String(text || '').replace(/[\p{P}\p{S}\s\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/gu, '');
  const chars = [...clean].length;
  if (chars === 0) return Math.min(rawDurMs, 500);
  // Keep natural slow speech (e.g. a 6-base-char greeting over 4.3s), while trimming
  // single/short tokens whose end_offset stretches across 5–12s of trailing silence.
  const isAnomalousShortToken = chars <= 3 && rawDurMs > chars * 900 + 800;
  if (isAnomalousShortToken || rawDurMs > MAX_CUE_MS) {
    const reasonableSpeechMs = Math.min(MAX_CUE_MS, Math.max(900, chars * 550 + 550));
    return Math.min(rawDurMs, reasonableSpeechMs);
  }
  return rawDurMs;
}

function wordSeparator(prev, next) {
  if (!prev || (/^\p{P}/u.test(next) && !/^[\p{Ps}\p{Pi}]/u.test(next))) return '';
  if (/[\p{Ps}\p{Pi}'’\-]$/u.test(prev)) return '';
  if (/[、，]$/.test(prev) && NO_SPACE_SCRIPT_START.test(next)) return '';
  if (/(?:ครับ|ค่ะ|คะ)$/.test(prev) && /^[ก-๙]/.test(next)) return ' ';
  if (NO_SPACE_SCRIPT_END.test(prev) && NO_SPACE_SCRIPT_START.test(next)) return '';
  return ' ';
}

// Use the transcript's actual spaces (including Thai phrase boundaries) only
// when it matches the annotations. Never replace or invent timed words.
function annotatedWords(item) {
  const words = (item.annotations ?? [])
    .filter((word) => word.type === 'word_info' && word.text?.trim())
    .map((word) => ({ ...word, text: word.text.trim() }));
  const source = item.text?.trim().replace(/\s+/g, ' ');
  if (!source) return words;

  let cursor = 0;
  const aligned = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const space = source[cursor] === ' ';
    if (space) cursor++;
    if (!source.startsWith(word.text, cursor)) return words;
    cursor += word.text.length;
    // Some responses include sentence punctuation only in the full text.
    let text = word.text;
    const next = words[i + 1];
    while (/[.,!?;:…。，！？、]/.test(source[cursor]) && !(next && source.startsWith(next.text, cursor))) {
      text += source[cursor++];
    }
    aligned.push({ ...word, text, separator: i === 0 ? undefined : space ? ' ' : '' });
  }
  return cursor === source.length ? aligned : words;
}

const PAUSE_MS = 700;
const MAX_CUE_MS = 5000;
const MAX_CUE_UNITS = 64;

function isJapaneseContinuation(word, next) {
  if (!next || next.separator || next.startMs - word.endMs >= PAUSE_MS) return false;
  if (SENTENCE_END_RE.test(word.text) || CLAUSE_PUNCT_END_RE.test(word.text)) return false;
  if (!JP_SCRIPT_END.test(word.text) || !JP_SCRIPT_START.test(next.text)) return false;

  if (JP_SMALL_OR_BOUND_START_RE.test(next.text)) return true;

  const cleanNext = next.text.replace(/[。、！？!?….,」』)"'”’]+$/g, '');
  if (!cleanNext) return true;
  if (JP_SINGLE_HIRAGANA_RE.test(cleanNext)) return true;
  if (JP_CONTINUATION_TAIL_RE.test(cleanNext)) return true;
  return false;
}

function breakCost(word, next) {
  if (!next || next.startMs - word.endMs >= PAUSE_MS) return 0;
  if (SENTENCE_END_RE.test(word.text)) return -7;
  if (word.midWordAfter || (!next.separator && JP_DANGLING_END_RE.test(word.text))) return 35;
  if (isJapaneseContinuation(word, next)) return 28;
  if (/^(?:a|an|the|of|in|on|at|to|for|with|and|or|but|then|is|are|was|were|we|they|you|i)$/i.test(word.text)
    || /^(?:of|ค่ะ|ครับ|คะ)$/i.test(next.text)) return 12;
  if (next.startMs - word.endMs >= 300 || /(?:[,;:，、]|ครับ|ค่ะ|คะ|นะ)$/.test(word.text)
    || (next.separator && NO_SPACE_SCRIPT_END.test(word.text) && NO_SPACE_SCRIPT_START.test(next.text))
    || /^(?:and|but|or|we|they|you|i)$/i.test(next.text)) return 1;
  if (JP_CLAUSE_PARTICLE_END_RE.test(word.text)) return 2;
  return 5;
}

// Mark adjacent NO_SPACE_SCRIPT tokens whose boundary falls inside a word according
// to Intl.Segmenter (e.g. は|い, う|ん, なん|か, あ|の, Thai compound words).
function markMidWordBoundaries(words) {
  let i = 0;
  while (i < words.length) {
    if (!NO_SPACE_SCRIPT_END.test(words[i].text)) {
      i += 1;
      continue;
    }
    let j = i;
    while (
      j + 1 < words.length &&
      !words[j + 1].separator &&
      words[j + 1].startMs - words[j].endMs < PAUSE_MS &&
      NO_SPACE_SCRIPT_END.test(words[j].text) &&
      NO_SPACE_SCRIPT_START.test(words[j + 1].text)
    ) {
      j += 1;
    }
    if (j > i) {
      let runText = '';
      const ends = [];
      for (let k = i; k <= j; k++) {
        runText += words[k].text;
        ends.push(runText.length);
      }
      const locale = JP_SCRIPT_RE.test(runText)
        ? 'ja'
        : THAI_SCRIPT_RE.test(runText)
          ? 'th'
          : null;
      const segmenter = locale ? getWordSegmenter(locale) : null;
      if (segmenter) {
        const boundaries = new Set([0, runText.length]);
        for (const seg of segmenter.segment(runText)) {
          boundaries.add(seg.index);
        }
        for (let k = i; k < j; k++) {
          const offset = ends[k - i];
          if (!boundaries.has(offset)) {
            words[k].midWordAfter = true;
          }
        }
      }
    }
    i = j + 1;
  }
}

// Split an oversized single word_info token (e.g. merged multi-sentence ASR hallucination)
// so segmentWords can respect MAX_CUE_UNITS without losing spoken sentences.
function splitOversizedWord(word) {
  const cleaned = collapseInterjectionRepeatsInText(word.text);
  if (cueDisplayUnits(cleaned) <= MAX_CUE_UNITS) {
    return cleaned === word.text ? [word] : [{ ...word, text: cleaned }];
  }

  let pieces = cleaned
    .split(/(?<=[.!?。！？…]["'”’」』)]?)\s+/)
    .flatMap((part) => part.split(/(?<=[。！？…])(?=\S)/))
    .map((s) => s.trim())
    .filter(Boolean);

  if (pieces.some((p) => cueDisplayUnits(p) > MAX_CUE_UNITS)) {
    pieces = pieces.flatMap((part) => {
      if (cueDisplayUnits(part) <= MAX_CUE_UNITS) return [part];
      const byClause = part
        .split(/(?<=[,;:，、])\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      return byClause.length > 1 ? byClause : part.split(/\s+/).filter(Boolean);
    });
  }

  if (pieces.length <= 1) {
    return [{ ...word, text: cleaned }];
  }

  const totalUnits = pieces.reduce((sum, p) => sum + Math.max(1, cueDisplayUnits(p)), 0);
  const rawSpan = Math.max(pieces.length, word.endMs - word.startMs);
  const out = [];
  let accUnits = 0;
  for (let idx = 0; idx < pieces.length; idx++) {
    const piece = pieces[idx];
    const u = Math.max(1, cueDisplayUnits(piece));
    const pStart = word.startMs + Math.round((rawSpan * accUnits) / totalUnits);
    accUnits += u;
    const pEnd = Math.max(pStart + 1, word.startMs + Math.round((rawSpan * accUnits) / totalUnits));
    out.push({
      startMs: pStart,
      endMs: pEnd,
      separator: idx === 0 ? word.separator : wordSeparator(pieces[idx - 1], piece),
      text: piece,
      stalled: idx > 0 ? true : word.stalled,
    });
  }
  return out;
}

// Collapse rapid-fire / stalled pure-interjection bursts inside the token stream
// (e.g. 40 stalled "あ。" tokens in a row) while preserving paced interjections across time.
function collapseRapidInterjectionTokens(words, maxConsecutive = 2) {
  if (words.length < 3) return words;
  const out = [];
  let runCount = 0;

  for (const word of words) {
    const isInterj = PURE_INTERJECTION_TOKEN_RE.test(word.text);
    const prev = out.at(-1);
    const tightlyPacked = prev && (word.stalled || word.startMs - prev.endMs < 250);

    if (isInterj) {
      runCount = tightlyPacked ? runCount + 1 : 1;
      if (runCount <= maxConsecutive) {
        out.push(word);
      } else if (prev) {
        const mergedDur = clampRawWordDurationMs(prev.text, Math.max(prev.endMs, word.endMs) - prev.startMs);
        prev.endMs = Math.max(prev.endMs, prev.startMs + mergedDur);
      }
      continue;
    }

    runCount = 0;
    out.push(word);
  }
  return out;
}

// Distribute strictly monotonic timestamps across any stalled-timestamp run so
// segmentWords and fitGeneratedCueTiming never re-merge distinct sentences back into one cue.
function normalizeMonotonicWordTimes(words) {
  let i = 1;
  while (i < words.length) {
    if (words[i].startMs > words[i - 1].startMs) {
      i += 1;
      continue;
    }
    const runStartIdx = i - 1;
    let runEndIdx = i;
    while (
      runEndIdx + 1 < words.length &&
      (words[runEndIdx + 1].stalled || words[runEndIdx + 1].startMs <= words[runStartIdx].startMs)
    ) {
      runEndIdx += 1;
    }

    const count = runEndIdx - runStartIdx + 1;
    const baseStart = words[runStartIdx].startMs;
    let maxEnd = baseStart + count;
    let totalUnits = 0;
    for (let k = runStartIdx; k <= runEndIdx; k++) {
      maxEnd = Math.max(maxEnd, words[k].endMs);
      totalUnits += Math.max(1, cueDisplayUnits(words[k].text));
    }

    const nextStart = runEndIdx + 1 < words.length ? words[runEndIdx + 1].startMs : null;
    const desiredSpan = Math.max(maxEnd - baseStart, Math.min(count * 450, 4000));
    const span = nextStart !== null && nextStart > baseStart
      ? Math.max(count, Math.min(desiredSpan, nextStart - baseStart))
      : Math.max(count, desiredSpan);

    let accUnits = 0;
    let prevStart = baseStart - 1;
    for (let k = runStartIdx; k <= runEndIdx; k++) {
      const u = Math.max(1, cueDisplayUnits(words[k].text));
      const idealStart = baseStart + Math.round((span * accUnits) / totalUnits);
      const startMs = Math.max(prevStart + 1, idealStart);
      accUnits += u;
      const idealEnd = baseStart + Math.round((span * accUnits) / totalUnits);
      const endMs = Math.max(startMs + 1, idealEnd);
      words[k].startMs = startMs;
      words[k].endMs = endMs;
      words[k].stalled = false;
      prevStart = startMs;
    }

    i = runEndIdx + 1;
  }
}

// Pick boundaries for the entire utterance, so the last few words also get
// a readable slot. Only look ahead one cue (at most 5 seconds / 64 display units).
function segmentWords(words) {
  const breaks = words.map((word, i) => breakCost(word, words[i + 1]));
  const costs = new Array(words.length + 1).fill(0);
  const choices = [];
  for (let i = words.length - 1; i >= 0; i--) {
    const startMs = words[i].startMs;
    let text = '';
    let units = 0;
    let endMs = startMs;
    costs[i] = Infinity;
    for (let j = i; j < words.length; j++) {
      const word = words[j];
      if (j > i && word.startMs - endMs >= PAUSE_MS) break;
      const piece = (j === i ? '' : word.separator) + word.text;
      const nextUnits = units + cueDisplayUnits(piece);
      const nextEndMs = Math.max(endMs, word.endMs);
      const duration = nextEndMs - startMs;
      if (j > i && (duration > MAX_CUE_MS || nextUnits > MAX_CUE_UNITS)) break;

      text += piece;
      units = nextUnits;
      endMs = nextEndMs;

      // Prefer roughly three seconds, penalize very short fragments and overly dense fast lines.
      const shortfall = Math.max(0, MIN_GENERATED_CUE_MS - duration);
      const lengthCost = ((duration - 3000) / 1000) ** 2 + (shortfall / 500) ** 2;
      const unitsPerSec = (units * 1000) / Math.max(duration, 400);
      const excessRate = Math.max(0, unitsPerSec - 22);
      const densityCost = units > 36
        ? ((units - 36) / 14) ** 2 + (excessRate / 10) ** 2
        : 0;
      const cost = lengthCost + densityCost + breaks[j] + costs[j + 1];
      if (cost < costs[i]) {
        costs[i] = cost;
        choices[i] = { cue: { startMs, endMs, text }, next: j + 1 };
      }
    }
  }
  const cues = [];
  for (let i = 0; i < words.length; i = choices[i].next) cues.push(choices[i].cue);
  return cues;
}

function extractCuesFromSteps(interaction, offsetMs = 0) {
  const content = (interaction.steps ?? [])
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((item) => item.type === 'text');
  if (!content.length) return [];

  const rawWords = [];
  let leadingText = '';
  for (const word of content.flatMap(annotatedWords)) {
    const prev = rawWords.at(-1);
    const cleanedWordText = collapseInterjectionRepeatsInText(word.text);
    const separator = word.separator ?? wordSeparator(prev?.text || leadingText, cleanedWordText);
    const start = Math.round(Number.parseFloat(word.start_offset) * 1000);
    const end = Math.round(Number.parseFloat(word.end_offset) * 1000);
    const isPunct = /^\p{P}/u.test(cleanedWordText);

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) {
      if (prev) {
        const canMergeUntimed =
          isPunct ||
          (!SENTENCE_END_RE.test(prev.text) &&
            cueDisplayUnits(prev.text + separator + cleanedWordText) <= MAX_CUE_UNITS * 0.75);
        if (canMergeUntimed) {
          prev.text += separator + cleanedWordText;
        } else {
          rawWords.push({
            startMs: prev.startMs,
            endMs: Math.max(prev.startMs + 1, prev.endMs),
            separator,
            text: cleanedWordText,
            stalled: true,
          });
        }
      } else {
        leadingText += separator + cleanedWordText;
      }
      continue;
    }

    const startMs = start + offsetMs;
    const clampedDur = clampRawWordDurationMs(cleanedWordText, end - start);
    const endMs = Math.max(startMs + 1, startMs + clampedDur);
    // Keep punctuation and fragments of the same word together, but never
    // pull a new utterance across a pause because of a trailing quote or dash.
    const attached = prev && !separator && startMs - prev.endMs < PAUSE_MS && (
      isPunct || /['’\-]$/.test(prev.text)
      || (/[a-z0-9]$/i.test(prev.text) && /^[a-z0-9]/i.test(cleanedWordText))
    );
    const canMergeStalled =
      prev &&
      startMs <= prev.startMs &&
      !SENTENCE_END_RE.test(prev.text) &&
      cueDisplayUnits(prev.text + separator + cleanedWordText) <= MAX_CUE_UNITS * 0.75;

    if (attached || canMergeStalled) {
      prev.text += separator + cleanedWordText;
      prev.endMs = Math.max(prev.endMs, endMs);
    } else {
      rawWords.push({
        startMs,
        endMs,
        separator,
        text: leadingText ? leadingText + separator + cleanedWordText : cleanedWordText,
        stalled: Boolean(prev && startMs <= prev.startMs),
      });
      leadingText = '';
    }
  }
  if (!rawWords.length && (leadingText || content.some((item) => item.text?.trim()))) {
    throw new Error('Transcription returned text without word timestamps');
  }

  const expanded = rawWords.flatMap(splitOversizedWord);
  const words = collapseRapidInterjectionTokens(expanded);
  normalizeMonotonicWordTimes(words);
  markMidWordBoundaries(words);
  const cues = segmentWords(words).map((cue) => {
    const cleaned = collapseInterjectionRepeatsInText(cue.text);
    return cleaned === cue.text ? cue : { ...cue, text: cleaned };
  });
  return throttleInterjectionStreaks(cues);
}

export function transcriptToCues(interaction, offsetMs = 0) {
  if (interaction.status !== 'completed') {
    const reason = String(interaction.incomplete_details?.reason || interaction.error?.message || '').trim();
    const err = new Error(`Transcription status: ${interaction.status || 'unknown'}${reason ? ` (${reason})` : ''}`);
    err.transcriptionStatus = interaction.status || 'unknown';
    err.model = TRANSCRIBE_MODEL;
    if (interaction.status === 'incomplete') {
      try {
        err.partialCues = extractCuesFromSteps(interaction, offsetMs);
      } catch (_) {
        err.partialCues = [];
      }
    }
    throw err;
  }
  return extractCuesFromSteps(interaction, offsetMs);
}

export async function transcribeWithAutoSplit({
  startSec,
  endSec,
  readAudio,
  sliceSubChunk,
  transcribe,
  minSplitSec = 90,
  onSplit,
  onPartialFallback,
  splitState,
  saveSplit,
  child = false,
}) {
  const key = startSec + '-' + endSec;
  if (Array.isArray(splitState?.[key])) return splitState[key];
  async function remember(cues) {
    if (child && splitState) {
      splitState[key] = cues;
      await saveSplit();
    }
    return cues;
  }
  try {
    if (splitState?.[key] === 'split') {
      throw Object.assign(new Error('ใช้แผนแบ่งช่วงเดิม'), { transcriptionStatus: 'incomplete' });
    }
    const audio = await readAudio();
    return remember(await transcribe(audio, Math.round(startSec * 1000)));
  } catch (err) {
    if (err?.transcriptionStatus !== 'incomplete') throw err;

    const spanSec = Math.max(0, Number(endSec) - Number(startSec));
    if (spanSec < minSplitSec * 2) {
      const recovered = Array.isArray(err.partialCues) ? err.partialCues : [];
      await onPartialFallback?.({ startSec, endSec, recoveredCount: recovered.length, reason: err.message });
      return remember(recovered);
    }

    const midSec = Number((Number(startSec) + spanSec / 2).toFixed(3));
    if (splitState && splitState[key] !== 'split') {
      splitState[key] = 'split';
      await saveSplit();
    }
    await onSplit?.({ startSec, midSec, endSec, reason: err.message });

    const leftSub = await sliceSubChunk(startSec, midSec);
    let leftCues;
    try {
      leftCues = await transcribeWithAutoSplit({
        startSec,
        endSec: midSec,
        readAudio: leftSub.readAudio,
        sliceSubChunk,
        transcribe,
        minSplitSec,
        onSplit,
        onPartialFallback,
        splitState, saveSplit, child: true,
      });
    } finally {
      await leftSub.cleanup?.();
    }

    const rightSub = await sliceSubChunk(midSec, endSec);
    let rightCues;
    try {
      rightCues = await transcribeWithAutoSplit({
        startSec: midSec,
        endSec,
        readAudio: rightSub.readAudio,
        sliceSubChunk,
        transcribe,
        minSplitSec,
        onSplit,
        onPartialFallback,
        splitState, saveSplit, child: true,
      });
    } finally {
      await rightSub.cleanup?.();
    }

    return [...leftCues, ...rightCues];
  }
}

export async function transcribeAudio(audio, offsetMs, apiKey, request, { languageCode = '' } = {}) {
  const headers = { 'x-goog-api-key': apiKey };
  const start = await request(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(audio.length),
      'X-Goog-Upload-Header-Content-Type': 'audio/mpeg',
    },
    body: JSON.stringify({ file: { display_name: 'TubeLock subtitle audio' } }),
  });
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadUrl) {
    const err = new Error(`Gemini upload start: HTTP ${start.status}`);
    err.httpStatus = start.status;
    err.model = TRANSCRIBE_MODEL;
    throw err;
  }

  const upload = await request(uploadUrl, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: audio,
  }, 1);
  if (!upload.ok) {
    const err = new Error(`Gemini audio upload: HTTP ${upload.status}`);
    err.httpStatus = upload.status;
    err.model = TRANSCRIBE_MODEL;
    throw err;
  }
  const { file } = await upload.json();
  if (!file?.uri || !file?.name) throw new Error('Gemini upload returned no file reference');

  try {
    const transcriptionConfig = {
      ...(languageCode ? { language_codes: [languageCode] } : {}),
      mode: { type: 'verbatim', timestamp_granularities: ['word'] },
    };
    const result = await request(`${API}/v1beta/interactions`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: TRANSCRIBE_MODEL,
        store: false,
        input: [{ type: 'audio', uri: file.uri, mime_type: file.mimeType || 'audio/mpeg' }],
        generation_config: {
          transcription_config: transcriptionConfig,
        },
      }),
    }, 3, 2500, 180000, { retryOnTimeout: false, rateLimitDelayMs: 62000 });
    if (!result.ok) {
      const rawText = await result.text().catch(() => '');
      let errorMsg = result.statusText;
      try {
        const parsed = JSON.parse(rawText);
        errorMsg = parsed?.error?.message || errorMsg;
      } catch (_) {}
      const retryAfterSec = parseRetryAfterSeconds(result.headers?.get?.('Retry-After'), rawText);
      const err = new Error(`Gemini Transcribe HTTP ${result.status}: ${errorMsg}`);
      err.httpStatus = result.status;
      err.retryAfterSec = retryAfterSec;
      err.isDailyQuotaExceeded = isDailyQuotaExceeded({
        httpStatus: result.status,
        retryAfterSec,
        errorText: rawText || errorMsg,
      });
      err.model = TRANSCRIBE_MODEL;
      throw err;
    }
    return transcriptToCues(await result.json(), offsetMs);
  } finally {
    await request(`${API}/v1beta/${file.name}`, { method: 'DELETE', headers }, 1, 0, 10000)
      .catch(() => {});
  }
}
