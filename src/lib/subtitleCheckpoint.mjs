export const SUBTITLE_CHECKPOINT_FILE = 'subtitle_asr_checkpoint.json';
export const SUBTITLE_CHECKPOINT_VERSION = 1;

// Never sleep longer than 2 minutes on HTTP 429; longer Retry-After (e.g. 80779s) means daily RPD quota is exhausted.
export const MAX_RETRY_AFTER_WAIT_SEC = 120;

const DAILY_QUOTA_PATTERN =
  /per[\s_-]*day|requests?[\s_-]*per[\s_-]*day|tokens?[\s_-]*per[\s_-]*day|daily[\s_-]*(?:quota|limit)|generate(?:content|requests)?perday|\brpd\b/i;

export function normalizeResumeMode(value) {
  return String(value || '').trim().toLowerCase() === 'fresh' ? 'fresh' : 'resume';
}

export function formatSubtitleClock(seconds) {
  const safe = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatThaiCountdown(totalSec) {
  const sec = Math.max(0, Math.ceil(Number(totalSec) || 0));
  if (sec <= 0) return 'พร้อมลองใหม่ได้แล้ว';
  if (sec < 60) return `${sec} วินาที`;
  const hours = Math.floor(sec / 3600);
  const mins = Math.ceil((sec % 3600) / 60);
  if (hours <= 0) return `${mins} นาที`;
  if (mins >= 60) return `${hours + 1} ชม.`;
  return mins > 0 ? `${hours} ชม. ${mins} นาที` : `${hours} ชม.`;
}

/**
 * Extracts retry delay (in whole seconds) from HTTP Retry-After header and/or Gemini JSON error details.
 */
export function parseRetryAfterSeconds(headerValue, errorBodyText = '', nowMs = Date.now()) {
  let maxSec = 0;

  if (headerValue != null && String(headerValue).trim() !== '') {
    const raw = String(headerValue).trim();
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      maxSec = Math.max(maxSec, Math.ceil(Number(raw)));
    } else {
      const parsedDateMs = Date.parse(raw);
      if (Number.isFinite(parsedDateMs) && parsedDateMs > nowMs) {
        maxSec = Math.max(maxSec, Math.ceil((parsedDateMs - nowMs) / 1000));
      }
    }
  }

  if (errorBodyText) {
    const text = String(errorBodyText);
    const jsonRetryMatch = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
    if (jsonRetryMatch) {
      maxSec = Math.max(maxSec, Math.ceil(Number(jsonRetryMatch[1])));
    }
    const proseMatch = text.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i);
    if (proseMatch) {
      maxSec = Math.max(maxSec, Math.ceil(Number(proseMatch[1])));
    }
  }

  return Number.isFinite(maxSec) && maxSec > 0 ? maxSec : 0;
}

export function isDailyQuotaExceeded({ httpStatus = 0, retryAfterSec = 0, errorText = '' } = {}) {
  if (Number(httpStatus) !== 429) return false;
  if (Number(retryAfterSec) > MAX_RETRY_AFTER_WAIT_SEC) return true;
  if (DAILY_QUOTA_PATTERN.test(String(errorText || ''))) return true;
  return false;
}

export function createEmptyCheckpoint({
  videoId,
  model,
  chunkSeconds,
  sourceLanguage = '',
  audioDurationSec = 0,
  totalChunks = 0,
}) {
  return {
    version: SUBTITLE_CHECKPOINT_VERSION,
    videoId: Number(videoId) || 0,
    model: String(model || ''),
    chunkSeconds: Number(chunkSeconds) || 300,
    sourceLanguage: String(sourceLanguage || ''),
    audioDurationSec: Number(audioDurationSec) || 0,
    totalChunks: Number(totalChunks) || 0,
    completedChunks: 0,
    updatedAt: new Date().toISOString(),
    chunks: {},
  };
}

export function isCheckpointCompatible(
  checkpoint,
  { model, chunkSeconds, sourceLanguage = '', audioDurationSec = 0, totalChunks = 0 } = {}
) {
  if (!checkpoint || typeof checkpoint !== 'object') return false;
  if (checkpoint.version !== SUBTITLE_CHECKPOINT_VERSION) return false;
  if (!checkpoint.chunks || typeof checkpoint.chunks !== 'object') return false;
  if (String(checkpoint.model || '') !== String(model || '')) return false;
  if (Number(checkpoint.chunkSeconds) !== Number(chunkSeconds)) return false;
  if (Number(checkpoint.totalChunks) !== Number(totalChunks) || Number(totalChunks) <= 0) return false;
  if (String(checkpoint.sourceLanguage || '') !== String(sourceLanguage || '')) return false;
  const savedDur = Number(checkpoint.audioDurationSec) || 0;
  const currentDur = Number(audioDurationSec) || 0;
  if (savedDur > 0 && currentDur > 0 && Math.abs(savedDur - currentDur) > 5) return false;
  return true;
}

export function summarizeCheckpoint(checkpoint, totalChunks, totalDurationSec = 0) {
  const safeTotal = Math.max(0, Number(totalChunks) || Number(checkpoint?.totalChunks) || 0);
  const safeTotalDur = Math.max(0, Number(totalDurationSec) || Number(checkpoint?.audioDurationSec) || 0);
  const chunksMap = checkpoint?.chunks && typeof checkpoint.chunks === 'object' ? checkpoint.chunks : {};

  let completedChunks = 0;
  let completedDurationSec = 0;
  let cuesCount = 0;
  let nextChunkIndex = 0;

  for (let i = 1; i <= safeTotal; i++) {
    const entry = chunksMap[String(i)];
    if (entry && Array.isArray(entry.cues)) {
      completedChunks += 1;
      const start = Number(entry.startSec) || 0;
      const end = Number(entry.endSec) || start;
      completedDurationSec += Math.max(0, end - start);
      cuesCount += entry.cues.length;
    } else if (!nextChunkIndex) {
      nextChunkIndex = i;
    }
  }

  const remainingChunks = Math.max(0, safeTotal - completedChunks);
  const percent = safeTotal > 0 ? Math.min(100, Math.round((completedChunks / safeTotal) * 100)) : 0;

  return {
    completedChunks,
    totalChunks: safeTotal,
    nextChunkIndex: remainingChunks > 0 ? nextChunkIndex : 0,
    remainingChunks,
    completedDurationSec: Math.round(completedDurationSec),
    totalDurationSec: Math.round(safeTotalDur),
    cuesCount,
    percent,
  };
}

export function flattenCheckpointCues(checkpoint, totalChunks) {
  const safeTotal = Math.max(0, Number(totalChunks) || Number(checkpoint?.totalChunks) || 0);
  const chunksMap = checkpoint?.chunks && typeof checkpoint.chunks === 'object' ? checkpoint.chunks : {};
  const merged = [];
  for (let i = 1; i <= safeTotal; i++) {
    const entry = chunksMap[String(i)];
    if (entry && Array.isArray(entry.cues)) {
      merged.push(...entry.cues);
    }
  }
  return merged;
}

/**
 * Classifies worker errors into clear, actionable Thai diagnostics for DB `subtitle_meta` and UI cards.
 */
export function classifySubtitleError(error, context = {}, nowMs = Date.now()) {
  const rawMessage = String(error?.message || error || 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ').trim();
  const rawError = rawMessage.slice(0, 320);
  const httpStatus = Number(error?.httpStatus || 0) || Number(rawMessage.match(/HTTP\s+(\d{3})/i)?.[1] || 0);
  const retryAfterSec =
    Number(error?.retryAfterSec || 0) || parseRetryAfterSeconds('', rawMessage, nowMs);
  const phase = String(context.phase || 'asr');
  const model = String(error?.model || context.model || '');
  const failedChunkIndex = Number(context.chunkIndex || 0) || null;
  const totalChunks = Number(context.totalChunks || 0) || 0;
  const failedRange = String(context.chunkRange || '');
  const completedChunks = Number(context.completedChunks || 0) || 0;
  const totalDurationSec = Number(context.totalDurationSec || 0) || 0;
  const completedDurationSec = Number(context.completedDurationSec || 0) || 0;
  const hasCheckpoint = Boolean(context.hasCheckpoint && completedChunks > 0);
  const nextChunkIndex =
    totalChunks > 0 && completedChunks < totalChunks ? completedChunks + 1 : null;
  const remainingChunks = Math.max(0, totalChunks - completedChunks);

  const progressSnippet =
    hasCheckpoint && totalChunks > 0
      ? `บันทึกความคืบหน้าไว้แล้ว ${completedChunks}/${totalChunks} ช่วง (${formatSubtitleClock(completedDurationSec)} / ${formatSubtitleClock(totalDurationSec)}) บน OneDrive`
      : '';

  const dailyQuota =
    Boolean(error?.isDailyQuotaExceeded) ||
    isDailyQuotaExceeded({ httpStatus, retryAfterSec, errorText: rawMessage });

  if (dailyQuota) {
    const retryAvailableAt =
      retryAfterSec > 0 ? new Date(nowMs + retryAfterSec * 1000).toISOString() : null;
    const waitLabel = retryAfterSec > 0 ? `ประมาณ ${formatThaiCountdown(retryAfterSec)}` : 'รอโควตารายวันรีเซ็ต';
    const estRemainingMin = remainingChunks > 0 ? Math.max(1, remainingChunks) : 0;

    return {
      subtitleStatus: 'paused_quota',
      issue: {
        code: 'QUOTA_DAILY_EXCEEDED',
        title: `โควตารายวันของ ${model || 'Gemini ASR'} เต็มชั่วคราว`,
        detail: [
          failedChunkIndex && totalChunks
            ? `หยุดที่ช่วง ${failedChunkIndex}/${totalChunks}${failedRange ? ` (${failedRange})` : ''} เนื่องจากติดโควตารายวัน (HTTP 429)`
            : `ติดโควตารายวันของ ${model || 'Gemini API'} (HTTP 429)`,
          progressSnippet,
          retryAfterSec > 0 ? `API แจ้งให้รอ ${waitLabel}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
        httpStatus: 429,
        failedChunkIndex,
        failedRange,
        model,
        retryAfterSec: retryAfterSec || null,
        retryAvailableAt,
        canResume: hasCheckpoint,
        recommendedAction: hasCheckpoint && nextChunkIndex
          ? `รอโควตารีเซ็ต (${waitLabel}) แล้วกด "ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}" ผ่านหน้านี้ได้เลย (เหลืออีก ${remainingChunks} ช่วง ใช้เวลาประมาณ ${estRemainingMin} นาที)`
          : `รอโควตารีเซ็ต (${waitLabel}) แล้วกด "ลองสร้างซับใหม่" ผ่านหน้านี้ได้เลย`,
        rawError,
      },
    };
  }

  if (httpStatus === 429 || /rate\s*limit|too\s*many\s*requests|resource_exhausted/i.test(rawMessage)) {
    const fallbackWait = retryAfterSec > 0 ? retryAfterSec : 60;
    const retryAvailableAt = new Date(nowMs + fallbackWait * 1000).toISOString();
    return {
      subtitleStatus: 'paused_quota',
      issue: {
        code: 'RATE_LIMIT',
        title: `ติดจำกัดความถี่ชั่วคราว (${model || 'Gemini API'})`,
        detail: [
          failedChunkIndex && totalChunks
            ? `ติด HTTP 429 ที่ช่วง ${failedChunkIndex}/${totalChunks}${failedRange ? ` (${failedRange})` : ''} เกินจำนวนครั้งลองใหม่`
            : 'เรียกใช้ API ถี่เกินกำหนดชั่วคราว (HTTP 429)',
          progressSnippet,
        ]
          .filter(Boolean)
          .join(' • '),
        httpStatus: 429,
        failedChunkIndex,
        failedRange,
        model,
        retryAfterSec: fallbackWait,
        retryAvailableAt,
        canResume: hasCheckpoint,
        recommendedAction: hasCheckpoint && nextChunkIndex
          ? `รอสักครู่ (~${formatThaiCountdown(fallbackWait)}) แล้วกด "ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}" เพื่อสานต่อจากจุดเดิม`
          : `รอสักครู่ (~${formatThaiCountdown(fallbackWait)}) แล้วกด "ลองสร้างซับใหม่"`,
        rawError,
      },
    };
  }

  if (httpStatus === 401 || httpStatus === 403 || /Missing GEMINI_API_KEY|API key|permission|unauthorized/i.test(rawMessage)) {
    return {
      subtitleStatus: 'failed',
      issue: {
        code: 'AUTH_ERROR',
        title: 'คีย์ API หรือสิทธิ์การเข้าถึงไม่ถูกต้อง',
        detail: [
          `เกิดข้อผิดพลาดด้านสิทธิ์การเข้าถึง${httpStatus ? ` (HTTP ${httpStatus})` : ''}`,
          progressSnippet,
        ]
          .filter(Boolean)
          .join(' • '),
        httpStatus: httpStatus || null,
        failedChunkIndex,
        failedRange,
        model,
        retryAfterSec: null,
        retryAvailableAt: null,
        canResume: hasCheckpoint,
        recommendedAction: 'ตรวจสอบ GEMINI_API_KEY / Azure Secrets ใน GitHub Actions แล้วกดลองใหม่จากหน้านี้',
        rawError,
      },
    };
  }

  if (/ไม่พบเสียงพูดในคลิป/i.test(rawMessage)) {
    return {
      subtitleStatus: 'failed',
      issue: {
        code: 'NO_SPEECH',
        title: 'ไม่พบเสียงพูดที่ชัดเจนในวิดีโอ',
        detail: 'ระบบถอดเสียงครบทุกช่วงแล้วแต่ไม่พบประโยคพูดสำหรับสร้างซับไตเติล',
        httpStatus: null,
        failedChunkIndex: null,
        failedRange: '',
        model,
        retryAfterSec: null,
        retryAvailableAt: null,
        canResume: false,
        recommendedAction: 'ตรวจสอบภาษาเสียงพูดตั้งต้น หรืออัปโหลดไฟล์ .SRT/.VTT ด้วยตนเอง',
        rawError,
      },
    };
  }

  if (phase === 'translate') {
    return {
      subtitleStatus: 'failed',
      issue: {
        code: 'TRANSLATE_ERROR',
        title: `ขั้นตอนแปลภาษาไทยขัดข้อง (${model || 'gemini-4-neon'})`,
        detail: [
          `ถอดเสียงต้นฉบับเสร็จครบทั้ง ${totalChunks || completedChunks} ช่วงแล้ว แต่ขั้นตอนแปลเป็นไทยไม่สำเร็จ`,
          hasCheckpoint ? 'บันทึกผลถอดเสียงต้นฉบับไว้ใน Checkpoint แล้ว — กดทำต่อจะข้ามขั้นตอนถอดเสียงและเริ่มแปลไทยทันที' : '',
        ]
          .filter(Boolean)
          .join(' • '),
        httpStatus: httpStatus || null,
        failedChunkIndex: null,
        failedRange: '',
        model: model || 'gemini-4-neon',
        retryAfterSec: retryAfterSec || null,
        retryAvailableAt: retryAfterSec > 0 ? new Date(nowMs + retryAfterSec * 1000).toISOString() : null,
        canResume: hasCheckpoint,
        recommendedAction: hasCheckpoint
          ? 'กด "ทำซับต่อจาก Checkpoint" เพื่อเริ่มแปลไทยทันทีโดยไม่ต้องเสียโควตาถอดเสียงใหม่'
          : 'กด "ลองสร้างซับใหม่" อีกครั้ง',
        rawError,
      },
    };
  }

  if (phase === 'audio' || /HLS ยังไม่ครบ|ไม่พบไฟล์|Cannot determine audio duration|FFmpeg/i.test(rawMessage)) {
    return {
      subtitleStatus: 'failed',
      issue: {
        code: 'AUDIO_ERROR',
        title: 'ไม่สามารถเตรียมไฟล์เสียงสำหรับถอดซับได้',
        detail: rawError,
        httpStatus: httpStatus || null,
        failedChunkIndex: null,
        failedRange: '',
        model,
        retryAfterSec: null,
        retryAvailableAt: null,
        canResume: false,
        recommendedAction: 'ตรวจสอบว่าไฟล์ต้นฉบับหรือ HLS แปลงเสร็จสมบูรณ์แล้ว จากนั้นกด "ลองสร้างซับใหม่"',
        rawError,
      },
    };
  }

  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /หมดเวลา|timed?\s*out/i.test(rawMessage)) {
    return {
      subtitleStatus: 'failed',
      issue: {
        code: 'TIMEOUT',
        title: 'การเชื่อมต่อกับ AI หมดเวลาชั่วคราว',
        detail: [
          failedChunkIndex && totalChunks
            ? `คำขอหมดเวลาระหว่างถอดเสียงช่วง ${failedChunkIndex}/${totalChunks}${failedRange ? ` (${failedRange})` : ''}`
            : 'คำขอไปยัง Gemini API ใช้เวลานานเกินกำหนด',
          progressSnippet,
        ]
          .filter(Boolean)
          .join(' • '),
        httpStatus: httpStatus || null,
        failedChunkIndex,
        failedRange,
        model,
        retryAfterSec: null,
        retryAvailableAt: null,
        canResume: hasCheckpoint,
        recommendedAction: hasCheckpoint && nextChunkIndex
          ? `กด "ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}" เพื่อสานต่อจากจุดที่ค้าง`
          : 'กด "ลองสร้างซับใหม่" อีกครั้ง',
        rawError,
      },
    };
  }

  return {
    subtitleStatus: 'failed',
    issue: {
      code: 'UNKNOWN',
      title: 'เกิดข้อผิดพลาดระหว่างสร้างซับไตเติล',
      detail: [
        failedChunkIndex && totalChunks
          ? `ขัดข้องที่ช่วง ${failedChunkIndex}/${totalChunks}${failedRange ? ` (${failedRange})` : ''}`
          : '',
        progressSnippet,
      ]
        .filter(Boolean)
        .join(' • ') || rawError,
      httpStatus: httpStatus || null,
      failedChunkIndex,
      failedRange,
      model,
      retryAfterSec: null,
      retryAvailableAt: null,
      canResume: hasCheckpoint,
      recommendedAction: hasCheckpoint && nextChunkIndex
        ? `กด "ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}" เพื่อสานต่อจากความคืบหน้าที่เซฟไว้ หรือดูรายละเอียดใน Log ด้านล่าง`
        : 'ตรวจสอบรายละเอียดใน Log ด้านล่างแล้วกด "ลองสร้างซับใหม่"',
      rawError,
    },
  };
}
