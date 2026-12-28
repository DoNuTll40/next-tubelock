import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { summarizeCheckpoint, validCues } from '../src/lib/subtitleCheckpoint.mjs';

export function signature(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Hash the cached MP3, not the temporary WAV which may be regenerated from it.
export async function identifyAudio(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

export function checkpointError(message, code = 'CHECKPOINT_INCOMPATIBLE', cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

export function checkIntervals(intervals, duration) {
  if (!Array.isArray(intervals) || !intervals.length || !intervals.every((span, i) =>
    Array.isArray(span) && span.length === 2 && span.every(Number.isFinite) &&
    span[0] >= (i ? intervals[i - 1][1] : 0) && span[1] > span[0] && span[1] <= duration * 1000 + 32)) {
    throw checkpointError('ข้อมูลช่วงเสียงพูดไม่ถูกต้อง');
  }
}

export function progressOf(cp, phase = cp.phase || 'asr') {
  const summary = summarizeCheckpoint(cp);
  const recovery = cp.recovery;
  const translations = cp.translation;
  return {
    ...summary, phase, hasCheckpoint: true,
    recoveryDone: recovery?.done || 0, recoveryTotal: recovery?.total || 0,
    recoveryDeferred: recovery?.deferred?.length || 0,
    recoveredCount: recovery?.cues?.length || 0,
    translatedCues: translations?.texts?.filter(Boolean).length || 0,
    translationTotal: translations?.texts?.length || 0,
    translatedBatches: translations?.done || 0, translationBatches: translations?.total || 0,
  };
}

// One writer per video. Snapshot before enqueueing so a later API response
// cannot change the progress associated with an earlier storage acknowledgment.
export function checkpointWriter(checkpoint, upload, confirmed) {
  let tail = Promise.resolve();
  return function save(phase) {
    checkpoint.phase = phase;
    checkpoint.updatedAt = new Date().toISOString();
    checkpoint.completedChunks = summarizeCheckpoint(checkpoint).completedChunks;
    const snapshot = structuredClone(checkpoint);
    tail = tail.then(async () => {
      try {
        await upload(snapshot);
      } catch (cause) {
        throw checkpointError('บันทึก Checkpoint ไม่สำเร็จ หยุดเพื่อรักษางานที่บันทึกไว้', 'CHECKPOINT_WRITE', cause);
      }
      await confirmed(progressOf(snapshot));
    });
    return tail;
  };
}

// Preserve split boundaries and completed sub-batches, including out-of-order
// results. Stop scheduling on failure, then drain work already in flight.
export async function translateSaved({ checkpoint, pending, context, model, language, prompt,
  concurrency, translate, save, logger, batchSize = 65, guardRequests = false }) {
  const key = signature([model, language, prompt, pending, context, batchSize]);
  const state = checkpoint.translation ??= {
    key, texts: Array(pending.length).fill(null), splits: {}, done: 0, total: Math.ceil(pending.length / batchSize),
  };
  if (state.key !== key || state.total !== Math.ceil(pending.length / batchSize) ||
      !Array.isArray(state.texts) || state.texts.length !== pending.length ||
      !state.texts.every(t => t === null || (typeof t === 'string' && t.trim())) ||
      !state.splits || typeof state.splits !== 'object') throw checkpointError('ข้อมูลหรือคำสั่งแปลเปลี่ยนไป');
  const complete = (start, end) => state.texts.slice(start, end).every(Boolean);
  const starts = Array.from({ length: state.total }, (_, i) => i * batchSize);
  const count = () => starts.filter(i => complete(i, i + batchSize)).length;
  state.done = count();
  if (checkpoint.phase !== 'translate' && checkpoint.phase !== 'upload') await save('translate');
  let failure;
  async function range(start, end, depth, label) {
    if (failure || complete(start, end)) return;
    const id = start + '-' + end;
    if (!state.splits[id]) {
      if (state.texts.slice(start, end).some(Boolean)) throw checkpointError('ข้อมูลการแบ่งชุดแปลไม่ครบ');
      let result;
      if (guardRequests) {
        state.inflight ??= {};
        if (state.inflight[id]) throw checkpointError('ยังไม่ทราบผลแปลชุดเดิม หยุดก่อนใช้โควตาซ้ำ');
        state.inflight[id]=true;
        await save('translate');
      }
      try {
        result = await translate(pending.slice(start, end), label);
        if (!validCues(result) || result.length !== end - start ||
            result.some((c, i) => c.startMs !== pending[start+i].startMs || c.endMs !== pending[start+i].endMs)) {
          throw Error('จำนวนคิวหรือเวลาแปลไม่ตรงกัน');
        }
      } catch (err) {
        if (guardRequests) {
          if (err.httpStatus===429) {
            delete state.inflight[id];
            await save('translate');
          }
          // A timeout may have been charged. Do not split or replay it.
          throw err;
        }
        if (err.isDailyQuotaExceeded || err.httpStatus || err.code?.startsWith('CHECKPOINT_') ||
            depth >= 2 || end - start < 2) throw err;
        state.splits[id] = true;
        await save('translate');
      }
      if (result && !state.splits[id]) {
        if (guardRequests) delete state.inflight[id];
        result.forEach((cue, i) => { state.texts[start + i] = cue.text; });
        state.done = count();
        await save('translate');
        await logger.log('บันทึกคำแปล ' + label + ' แล้ว', { toDb: true });
        return;
      }
    }
    if (end - start < 2 || depth >= 2) throw checkpointError('ขอบเขตชุดแปลเสียหาย');
    const mid = Math.floor((start + end) / 2);
    await range(start, mid, depth + 1, label + '-A');
    await range(mid, end, depth + 1, label + '-B');
  }
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, starts.length) }, async () => {
    while (!failure && cursor < starts.length) {
      const i = cursor++;
      const start = starts[i];
      try {
        await range(start, Math.min(start + batchSize, pending.length), 0, 'ชุด ' + (i + 1) + '/' + starts.length);
      } catch (err) {
        if (!failure || err.code === 'CHECKPOINT_WRITE') failure = err;
      }
    }
  }));
  if (failure) throw failure;
  return pending.map((cue, i) => ({ ...cue, text: state.texts[i] }));
}
