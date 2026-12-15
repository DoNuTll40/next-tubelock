import { cuesToSrt, parseSrtCues, parseSrtTimestampToMs, sanitizeCueText } from './subtitleUtils.js';

const MIN_MS = 200; // Matches parseSrtCues and timeline trim handles.
const DEFAULT_MS = 2000;

// Find the closest usable gap, treating overlapping imported cues as a union.
// At equal distance prefer the gap after the playhead.
export function suggestInsertRange(cues, currentMs, durationMs) {
  const limit = durationMs > 0 ? Math.floor(durationMs) : Infinity;
  const at = Math.max(0, Math.min(limit, Math.round(currentMs || 0)));
  let left = 0;
  let closest = null;
  let distance = Infinity;

  function consider(right) {
    if (right - left < MIN_MS) return;
    const offset = Math.max(left - at, at - right, 0);
    if (offset > distance) return;
    const startMs = at + MIN_MS <= right ? Math.max(left, at) : Math.max(left, right - DEFAULT_MS);
    closest = { startMs, endMs: Math.min(right, startMs + DEFAULT_MS) };
    distance = offset;
  }

  for (const cue of [...cues].sort((a, b) => a.startMs - b.startMs)) {
    if (cue.startMs >= limit) break;
    consider(cue.startMs);
    left = Math.max(left, cue.endMs);
  }
  consider(limit);
  return closest;
}

function readTimestamp(value) {
  const raw = value.trim();
  return /^\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{3}$/.test(raw) ? parseSrtTimestampToMs(raw) : null;
}

export function validateInsert(draft, cues, durationMs) {
  const startMs = readTimestamp(draft.start);
  const endMs = readTimestamp(draft.end);
  const text = sanitizeCueText(draft.text);
  if (startMs === null || endMs === null) return { error: 'ระบุเวลาในรูปแบบ HH:MM:SS,mmm' };
  if (endMs - startMs < MIN_MS) return { error: 'ซับต้องยาวอย่างน้อย 0.2 วินาที' };
  if (durationMs > 0 && endMs > durationMs) return { error: 'เวลาสิ้นสุดเกินความยาววิดีโอ' };
  const conflict = cues.findIndex(cue => cue.startMs < endMs && cue.endMs > startMs);
  if (conflict >= 0) return { error: 'ช่วงเวลานี้ทับกับประโยค #' + (conflict + 1) };
  if (!text) return { error: 'กรุณากรอกข้อความซับ' };
  const cue = { startMs, endMs, text };
  // A pasted SRT block must not silently add extra entries or drop dialogue.
  const parsed = parseSrtCues(cuesToSrt([cue]));
  if (parsed.length !== 1 || parsed[0].text !== text) {
    return { error: 'กรอกเฉพาะข้อความซับ แล้วใส่เวลาในช่องด้านบน' };
  }
  return { cue };
}
