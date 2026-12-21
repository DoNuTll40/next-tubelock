import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export async function detectSpeech(file) {
  const script = fileURLToPath(new URL('./speech-windows.py', import.meta.url));
  const { stdout } = await promisify(execFile)('python', [script, file], { maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Keep original offsets. Prefer pauses to hard cuts and leave contextual audio
// at either edge, without sending long gaps between utterances to ASR.
export function speechChunks(intervals, durationSec, limitSec) {
  const chunks = [];
  const limit = limitSec * 1000;
  const duration = Math.round(durationSec * 1000);
  for (const [from, to] of intervals) {
    let start = Math.max(0, from - 480);
    const end = Math.min(duration, to + 480);
    const last = chunks.at(-1);
    if (last && start - last.end <= 8000 && end - last.start <= limit) {
      last.end = end;
      continue;
    }
    if (last && start < last.end) start = last.end = Math.round((last.end + start) / 2);
    if (end > start) chunks.push({ start, end });
  }
  // Resolve padding between neighbours before splitting uninterrupted speech.
  return chunks.flatMap(({ start, end }) => {
    const count = Math.ceil((end - start) / limit);
    const boundary = i => Math.round(start + (end - start) * i / count) / 1000;
    return Array.from({ length: count }, (_, i) => ({ startSec: boundary(i), endSec: boundary(i + 1) }));
  });
}

export function alignSpeech(cues, intervals) {
  const result = [];
  let index = 0;
  for (const cue of cues) {
    while (index < intervals.length && intervals[index][1] <= cue.startMs) index++;
    const first = intervals[index];
    if (!first || first[0] >= cue.endMs) continue;
    let last = index;
    while (last + 1 < intervals.length && intervals[last + 1][0] < cue.endMs &&
      intervals[last + 1][0] - intervals[last][1] < 1000) last++;
    const startMs = Math.max(cue.startMs, first[0] - 160);
    const endMs = Math.min(cue.endMs, intervals[last][1] + 320);
    if (endMs - startMs >= 80) result.push({ ...cue, startMs, endMs });
  }
  return result;
}
