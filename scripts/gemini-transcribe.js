import { isDailyQuotaExceeded, parseRetryAfterSeconds } from '../src/lib/subtitleCheckpoint.mjs';
import { MIN_GENERATED_CUE_MS } from '../src/lib/subtitleUtils.js';

const API = 'https://generativelanguage.googleapis.com';
export const TRANSCRIBE_MODEL = 'gemini-transcribe-1';

const NO_SPACE_SCRIPT_END = /[\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]$/;
const NO_SPACE_SCRIPT_START = /^[\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/;

function wordSeparator(prev, next) {
  if (!prev || (/^\p{P}/u.test(next) && !/^[\p{Ps}\p{Pi}]/u.test(next))) return '';
  if (/[\p{Ps}\p{Pi}'’\-]$/u.test(prev)) return '';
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
const MAX_CUE_CHARS = 64;

function breakCost(word, next) {
  if (!next || next.startMs - word.endMs >= PAUSE_MS) return 0;
  if (/[.!?。！？…]["'”’」』)]?$/.test(word.text)) return -2;
  if (/^(?:a|an|the|of|in|on|at|to|for|with|and|or|but|then|is|are|was|were|we|they|you|i)$/i.test(word.text)
    || /^(?:of|ค่ะ|ครับ|คะ)$/i.test(next.text)) return 12;
  if (next.startMs - word.endMs >= 300 || /(?:[,;:，、]|ครับ|ค่ะ|คะ|นะ)$/.test(word.text)
    || (next.separator && NO_SPACE_SCRIPT_END.test(word.text) && NO_SPACE_SCRIPT_START.test(next.text))
    || /^(?:and|but|or|we|they|you|i)$/i.test(next.text)) return 1;
  return 5;
}

// Pick boundaries for the entire utterance, so the last few words also get
// a readable slot. Only look ahead one cue (at most 5 seconds / 64 characters).
function segmentWords(words) {
  const breaks = words.map((word, i) => breakCost(word, words[i + 1]));
  const costs = new Array(words.length + 1).fill(0);
  const choices = [];
  for (let i = words.length - 1; i >= 0; i--) {
    const startMs = words[i].startMs;
    let text = '';
    let endMs = startMs;
    costs[i] = Infinity;
    for (let j = i; j < words.length; j++) {
      const word = words[j];
      if (j > i && word.startMs - endMs >= PAUSE_MS) break;
      text += (j === i ? '' : word.separator) + word.text;
      endMs = Math.max(endMs, word.endMs);
      const duration = endMs - startMs;
      if (j > i && (duration > MAX_CUE_MS || text.length > MAX_CUE_CHARS)) break;

      // Prefer roughly three seconds and penalize very short fragments.
      const shortfall = Math.max(0, MIN_GENERATED_CUE_MS - duration);
      const lengthCost = ((duration - 3000) / 1000) ** 2 + (shortfall / 500) ** 2;
      const cost = lengthCost + breaks[j] + costs[j + 1];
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

  const words = [];
  let leadingText = '';
  for (const word of content.flatMap(annotatedWords)) {
    const prev = words.at(-1);
    const separator = word.separator ?? wordSeparator(prev?.text || leadingText, word.text);
    const start = Math.round(Number.parseFloat(word.start_offset) * 1000);
    const end = Math.round(Number.parseFloat(word.end_offset) * 1000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) {
      if (prev) prev.text += separator + word.text;
      else leadingText += separator + word.text;
      continue;
    }
    const startMs = start + offsetMs;
    const endMs = Math.max(startMs + 1, end + offsetMs);
    // Keep punctuation and fragments of the same word together, but never
    // pull a new utterance across a pause because of a trailing quote or dash.
    const attached = prev && !separator && startMs - prev.endMs < PAUSE_MS && (
      /^\p{P}/u.test(word.text) || /['’\-]$/.test(prev.text)
      || (/[a-z0-9]$/i.test(prev.text) && /^[a-z0-9]/i.test(word.text))
    );
    if (prev && (startMs <= prev.startMs || attached)) {
      prev.text += separator + word.text;
      prev.endMs = Math.max(prev.endMs, endMs);
    } else {
      words.push({ startMs, endMs, separator, text: leadingText ? leadingText + separator + word.text : word.text });
      leadingText = '';
    }
  }
  if (!words.length && (leadingText || content.some((item) => item.text?.trim()))) {
    throw new Error('Transcription returned text without word timestamps');
  }
  return segmentWords(words);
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
}) {
  try {
    const audio = await readAudio();
    return await transcribe(audio, Math.round(startSec * 1000));
  } catch (err) {
    if (err?.transcriptionStatus !== 'incomplete') throw err;

    const spanSec = Math.max(0, Number(endSec) - Number(startSec));
    if (spanSec < minSplitSec * 2) {
      const recovered = Array.isArray(err.partialCues) ? err.partialCues : [];
      await onPartialFallback?.({ startSec, endSec, recoveredCount: recovered.length, reason: err.message });
      return recovered;
    }

    const midSec = Number((Number(startSec) + spanSec / 2).toFixed(3));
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
