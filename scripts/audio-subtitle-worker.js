/**
 * TubeLock GitHub Actions Worker #1:
 * Audio Extraction & Gemini AI Subtitle Generator
 *
 * Flow:
 * 1. Reuse audio.mp3 or extract audio from the raw video or the lowest HLS rendition
 * 2. Prepare a speech-enhanced PCM track for ASR, preserving the original cache level
 * 3. Upload audio.mp3 to OneDrive /streams/stream_vid_{VIDEO_ID}/audio.mp3 & set audio_status = 'ready' in DB
 * 4. Upload audio to Google Gemini File API & generate accurate .SRT / .VTT subtitles
 * 5. Upload subtitles.srt & subtitles.vtt to OneDrive and save into Neon DB (subtitle_status = 'ready')
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { neon } from '@neondatabase/serverless';
import { canReuseSubtitleAudio, prepareSubtitleAudio, sliceAudioToMp3Chunk } from './asr-audio.mjs';
import { detectSpeech, speechChunks, alignSpeech } from './speech-windows.mjs';
import { recoverSpeech, readGeneratedTrack } from './recover-speech.mjs';
import { SUBTITLE_THAI_TRANSLATE_PROMPT } from '../src/lib/subtitlePrompts.js';
import { getVideoLanguage, normalizeVideoLanguageCode } from '../src/lib/videoLanguages.js';
import {
  transcribeAudio,
  transcribeWithAutoSplit,
  throttleInterjectionStreaks,
  TRANSCRIBE_MODEL,
} from './gemini-transcribe.js';
import {
  SUBTITLE_CHECKPOINT_FILE,
  MAX_RETRY_AFTER_WAIT_SEC,
  normalizeResumeMode,
  parseRetryAfterSeconds,
  isDailyQuotaExceeded,
  formatThaiCountdown,
  createEmptyCheckpoint,
  resolveAsrCheckpointResume,
  summarizeCheckpoint,
  flattenCheckpointCues,
  classifySubtitleError,
} from '../src/lib/subtitleCheckpoint.mjs';
import {
  cuesToSrt,
  convertSrtToVtt,
  fitGeneratedCueTiming,
  sanitizeCueText,
} from '../src/lib/subtitleUtils.js';
import {
  createWorkerLogger,
  downloadFileWithProgress,
  downloadRawSourceFromOneDrive,
  ensureWorkerLogsColumn,
  formatDurationShort,
  locateRawSourceOnOneDrive,
} from './worker-utils.js';

const VIDEO_ID = process.env.VIDEO_ID || process.argv[2];
const TRANSCRIBE_LLM_MODEL = 'gemini-3.8-flash';
const TRANSLATE_MODEL = 'gemini-4-neon';
const SOURCE_LANGUAGE_ENV = normalizeVideoLanguageCode(process.env.SOURCE_LANGUAGE || '');
const CUSTOM_PROMPT = (process.env.CUSTOM_PROMPT || '').trim();
const RESUME_MODE = normalizeResumeMode(process.env.RESUME_MODE || 'resume');

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const AZURE_TENANT_ID = (process.env.AZURE_TENANT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_ID = (process.env.AZURE_CLIENT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_SECRET = (process.env.AZURE_CLIENT_SECRET || '').replace(/['"]/g, '').trim();
let ONEDRIVE_USER_ID = (process.env.ONEDRIVE_USER_ID || '').replace(/['"]/g, '').trim();
ONEDRIVE_USER_ID = ONEDRIVE_USER_ID.replace('@donuttll40.', '@donutll40.');

const GEMINI_API_KEY = (
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_AI_API_KEY ||
  process.env.GOOGLE_API_KEY ||
  ''
).replace(/['"]/g, '').trim();

if (!VIDEO_ID) {
  console.error('❌ Missing required parameter: VIDEO_ID');
  process.exit(1);
}

if (!DATABASE_URL || !AZURE_TENANT_ID || !AZURE_CLIENT_ID || !AZURE_CLIENT_SECRET || !ONEDRIVE_USER_ID) {
  console.error('❌ Missing required database or OneDrive environment secrets.');
  process.exit(1);
}

const sql = neon(DATABASE_URL);

async function ensureAudioSubtitleColumns() {
  try {
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS audio_status VARCHAR(50) DEFAULT 'waiting';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_status VARCHAR(50) DEFAULT 'waiting';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_srt TEXT DEFAULT '';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_vtt TEXT DEFAULT '';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_tracks JSONB DEFAULT '[]'::jsonb;`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_model VARCHAR(100) DEFAULT '';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS subtitle_meta JSONB DEFAULT NULL;`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_language VARCHAR(20) DEFAULT '';`;
    await ensureWorkerLogsColumn(sql);
  } catch (err) {
    console.warn('[Schema check warning]:', err.message);
  }
}

async function saveSubtitleMeta(vidNum, meta) {
  try {
    const payload = JSON.stringify({
      ...meta,
      updatedAt: new Date().toISOString(),
    });
    await sql`
      UPDATE videos
      SET subtitle_meta = ${payload}::jsonb,
          updated_at = NOW()
      WHERE id = ${vidNum};
    `;
  } catch (err) {
    console.warn('[subtitle_meta update warning]:', err.message);
  }
}

async function fetchWithRetry(url, options = {}, retries = 4, delay = 2500, timeoutMs = 120000, { retryOnTimeout = true, rateLimitDelayMs = 0 } = {}) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 429 || res.status === 503 || res.status === 504) && i < retries - 1) {
        const retryAfterHeader = res.headers?.get?.('Retry-After') || '';
        const bodyPreview =
          res.status === 429 && typeof res.clone === 'function'
            ? await res.clone().text().catch(() => '')
            : '';
        const retryAfterSec = parseRetryAfterSeconds(retryAfterHeader, bodyPreview);
        if (
          res.status === 429 &&
          isDailyQuotaExceeded({ httpStatus: 429, retryAfterSec, errorText: bodyPreview })
        ) {
          console.warn(
            `⛔ [HTTP 429] โควตารายวันหมด${retryAfterSec > 0 ? ` (Retry-After: ${retryAfterSec}s ≈ ${formatThaiCountdown(retryAfterSec)})` : ''} — หยุดลองซ้ำทันทีเพื่อไม่ให้ Runner ค้าง`
          );
          return res;
        }
        const rawWaitMs = Math.max(delay, retryAfterSec * 1000, res.status === 429 ? rateLimitDelayMs : 0);
        const waitMs = Math.min(rawWaitMs, MAX_RETRY_AFTER_WAIT_SEC * 1000);
        console.warn(`⏳ [HTTP ${res.status}] รอ ${(waitMs / 1000).toFixed(1)}s แล้วลองใหม่รอบ ${i + 2}/${retries}...`);
        await new Promise((r) => setTimeout(r, waitMs));
        delay *= 1.5;
        continue;
      }
      return res;
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      console.warn(`⚠️ [Request Error ${i + 1}/${retries}]: ${err.name || 'Error'} - ${err.message}`);
      if (i === retries - 1 || (isTimeout && !retryOnTimeout)) throw err;
      await new Promise((r) => setTimeout(r, delay));
      delay *= 1.5;
    }
  }
}

let cachedToken = null;
let tokenExpiresAt = 0;

async function getGraphToken() {
  const now = Date.now();
  if (cachedToken && tokenExpiresAt > now + 120000) return cachedToken;

  const res = await fetchWithRetry(`https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: AZURE_CLIENT_ID,
      client_secret: AZURE_CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default',
    }),
  });

  if (!res.ok) {
    throw new Error(`Failed to obtain Graph token (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = now + (data.expires_in || 3600) * 1000;
  return cachedToken;
}

async function getUserDriveId() {
  const token = await getGraphToken();
  const res = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(ONEDRIVE_USER_ID)}/drive`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Failed to get OneDrive Drive ID (${res.status})`);
  const data = await res.json();
  return data.id;
}

async function ensureStreamFolder(driveId, videoId) {
  const token = await getGraphToken();
  const folderPath = `streams/stream_vid_${videoId}`;
  const checkRes = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${folderPath}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (checkRes.ok) {
    const d = await checkRes.json();
    return d.id;
  }

  // Ensure /streams parent exists
  let streamsParentId = 'root';
  const parentRes = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/streams`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (parentRes.ok) {
    streamsParentId = (await parentRes.json()).id;
  } else {
    const createParent = await fetchWithRetry(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/root/children`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'streams', folder: {} }),
      }
    );
    if (createParent.ok) streamsParentId = (await createParent.json()).id;
  }

  const createFolder = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${streamsParentId}/children`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `stream_vid_${videoId}`,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'replace',
      }),
    }
  );
  if (!createFolder.ok) {
    throw new Error(`Failed to ensure stream folder (${createFolder.status})`);
  }
  return (await createFolder.json()).id;
}

async function uploadSmallOrChunkedFile(driveId, folderId, fileName, filePath, contentType = 'application/octet-stream') {
  const token = await getGraphToken();
  const fileBuffer = await fs.promises.readFile(filePath);
  const fileSize = fileBuffer.length;

  if (fileSize < 4 * 1024 * 1024) {
    const url = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`;
    const res = await fetchWithRetry(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Length': fileSize.toString(),
        'Content-Type': contentType,
      },
      body: fileBuffer,
    });
    if (!res.ok) throw new Error(`Failed to upload ${fileName} (${res.status})`);
    return await res.json();
  }

  const sessionUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/createUploadSession`;
  const sessionRes = await fetchWithRetry(sessionUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace', name: fileName } }),
  });
  if (!sessionRes.ok) throw new Error(`Failed to create upload session for ${fileName}`);
  const { uploadUrl } = await sessionRes.json();

  const CHUNK_SIZE = 10 * 1024 * 1024;
  let offset = 0;
  while (offset < fileSize) {
    const end = Math.min(offset + CHUNK_SIZE, fileSize);
    const chunk = fileBuffer.subarray(offset, end);
    const putRes = await fetchWithRetry(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': chunk.length.toString(),
        'Content-Range': `bytes ${offset}-${end - 1}/${fileSize}`,
      },
      body: chunk,
    });
    if (putRes.status === 200 || putRes.status === 201) return await putRes.json();
    if (putRes.status === 202) offset = end;
    else throw new Error(`Chunk upload failed for ${fileName} (${putRes.status})`);
  }
}

function probeMediaDuration(filePath, inputOptions = []) {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1',
      ...inputOptions,
      filePath,
    ]);
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('close', () => {
      const rawSec = parseFloat(out.trim() || '0') || 0;
      const sec = rawSec > 0 ? Math.round(rawSec * 1000) / 1000 : 0;
      resolve(sec);
    });
    proc.on('error', () => resolve(0));
  });
}

function cleanTranslatedCueText(text) {
  const withoutArrows = String(text || '')
    .replace(/\d{1,3}:\d{1,2}(?::\d{1,3})?(?:[,.]\d{1,3})?\s*-->\s*\d{1,3}:\d{1,2}(?::\d{1,3})?(?:[,.]\d{1,3})?/g, ' ');
  return sanitizeCueText(withoutArrows)
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const SPEAKER_LABELS = {
  M: '(ชาย)', F: '(หญิง)',
  M1: '(ชาย 1)', M2: '(ชาย 2)',
  F1: '(หญิง 1)', F2: '(หญิง 2)',
};
const SOURCE_SPEAKER_PREFIX = /^\s*\[(M[12]?|F[12]?)\]\s*/;
const TRANSLATED_SPEAKER_PREFIX = /^\s*(?:\[(?:M[12]?|F[12]?)\]|\((?:ชาย|หญิง)(?:\s*[12])?\))\s*/;

function applyOriginalSpeakerLabels(original, translation) {
  const sourceLines = original.split(/\r?\n/).filter((line) => line.trim());
  const labels = sourceLines.map((line) => line.match(SOURCE_SPEAKER_PREFIX)?.[1]);
  const translatedLines = translation.split(/\r?\n/).filter((line) => line.trim());
  const hasLabels = labels.some(Boolean);
  if (hasLabels && translatedLines.length !== sourceLines.length) return '';

  const cleaned = translatedLines.map((line, index) => {
    const text = cleanTranslatedCueText(line.replace(TRANSLATED_SPEAKER_PREFIX, ''));
    const label = SPEAKER_LABELS[labels[index]];
    return text && label ? `${label} ${text}` : text;
  });
  if (hasLabels && cleaned.some((line) => !line)) return '';
  return cleaned.filter(Boolean).join(hasLabels ? '\n' : ' ');
}

function countScriptChars(text) {
  const plainText = String(text || '')
    .split('\n').map((line) => line.replace(SOURCE_SPEAKER_PREFIX, '')).join('\n')
    .replace(/\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3}\s*-->\s*\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3}/g, ' ')
    .replace(/^\d+$/gm, ' ');
  const thaiCount = (plainText.match(/[\u0E00-\u0E7F]/g) || []).length;
  const cjkCount = (plainText.match(/[\u4E00-\u9FFF\u3400-\u4DBF]/g) || []).length;
  const kanaCount = (plainText.match(/[\u3040-\u30FF]/g) || []).length;
  const hangulCount = (plainText.match(/[\uAC00-\uD7AF\u1100-\u11FF]/g) || []).length;
  const latinCount = (plainText.match(/[A-Za-z]/g) || []).length;
  return {
    thaiCount,
    cjkCount,
    kanaCount,
    hangulCount,
    latinCount,
    foreignTotal: cjkCount + kanaCount + hangulCount + latinCount,
  };
}

function normalizeModelCandidates(rawModel, { purpose = 'translate' } = {}) {
  const cleaned = String(rawModel || (purpose === 'transcribe' ? TRANSCRIBE_LLM_MODEL : TRANSLATE_MODEL))
    .replace(/^models\//i, '')
    .replace(/flesh/gi, 'flash')
    .trim();

  const tierList =
    purpose === 'transcribe'
      ? [
          'gemini-3.8-flash',
          'gemini-3.5-flash-lite',
          'gemini-3.5-flash',
          'gemini-3.1-flash-lite',
          'gemini-2.5-flash',
        ]
      : [
          'gemini-4-neon',
          'gemini-3.8-flash',
          'gemini-4-hydrogen',
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.5-flash',
          'gemini-2.5-flash',
        ];

  const isLegacyOrDeprecated = !cleaned || cleaned === 'gemini-2.5-flash-lite' || cleaned.startsWith('gemini-2.0-');
  const candidates = isLegacyOrDeprecated ? [...tierList, cleaned] : [cleaned, ...tierList];

  return Array.from(new Set(candidates.filter(Boolean)));
}

async function discoverAvailableGeminiModels(excludeSet = new Set()) {
  try {
    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const res = await fetch(listUrl);
    if (!res.ok) return [];
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const supported = models
      .filter((m) => {
        const name = String(m.name || '').replace(/^models\//i, '');
        return (
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          name.includes('gemini') &&
          !name.includes('image') &&
          !name.includes('tts') &&
          !name.includes('live') &&
          !name.includes('transcribe') &&
          !name.includes('omni') &&
          !name.includes('robotics') &&
          !name.includes('computer-use') &&
          !excludeSet.has(name)
        );
      })
      .map((m) => String(m.name).replace(/^models\//i, ''));

    const ordered = [
      ...supported.filter((n) => n.includes('flash-lite')),
      ...supported.filter((n) => n.includes('flash') && !n.includes('flash-lite')),
    ];
    return Array.from(new Set(ordered)).slice(0, 3);
  } catch (_) {
    return [];
  }
}

function parseJsonResponseSafe(rawText) {
  if (!rawText) return null;
  let cleaned = String(rawText).trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (_) {}
  return { rawFallbackText: cleaned };
}

const GEMINI_REQUEST_TIMEOUT_MS = 120000;
const ASR_CHUNK_SECONDS = 180;
const TRANSCRIBE_INTERVAL_MS = 1000; // Gentle 1s pacing (well within 150 RPM / 1M TPM on gemini-transcribe-1)
const TRANSLATE_CONCURRENCY = 3;

function buildRequestBodyForModel(rawBodyStr, modelName, allowThinkingTune = true) {
  if (!allowThinkingTune) return rawBodyStr;
  const lower = String(modelName || '').toLowerCase();
  const isGemini4 = lower.startsWith('gemini-4-');
  const isThinkingCapable =
    isGemini4 || ((lower.startsWith('gemini-2.5-') || lower.startsWith('gemini-3')) && !lower.includes('lite'));
  if (!isThinkingCapable) return rawBodyStr;

  try {
    const payload = JSON.parse(rawBodyStr);
    const genCfg = { ...(payload.generationConfig || {}) };
    if (isGemini4) {
      if (!genCfg.thinkingConfig) {
        genCfg.thinkingConfig = { thinkingLevel: 'low' };
      }
      // Gemini 4 models use server-managed sampling defaults.
      delete genCfg.temperature;
    } else if (!genCfg.thinkingConfig) {
      if (lower.startsWith('gemini-2.5-')) {
        genCfg.thinkingConfig = { thinkingBudget: lower.includes('pro') ? 128 : 0 };
      } else {
        const requiresLow = /^gemini-3\.[78]-flash(?:-|$)/.test(lower);
        genCfg.thinkingConfig = { thinkingLevel: requiresLow ? 'low' : 'minimal' };
      }
    }
    payload.generationConfig = genCfg;
    return JSON.stringify(payload);
  } catch (_) {
    return rawBodyStr;
  }
}

async function callGeminiWithFallback(
  requestBody,
  preferredModelName,
  logger = null,
  stepLabel = 'Gemini',
  { validateText = null, purpose = 'translate' } = {}
) {
  const candidates = normalizeModelCandidates(preferredModelName, { purpose });
  let lastErrorText = '';
  let lastStatus = 0;
  let lastEmptyReason = '';

  const inspectEmptyDiagnostic = (data) => {
    const cand = data?.candidates?.[0];
    const finishReason = cand?.finishReason || '';
    const blockReason = data?.promptFeedback?.blockReason || '';
    const highRatings = [
      ...(cand?.safetyRatings || []),
      ...(data?.promptFeedback?.safetyRatings || []),
    ]
      .filter((r) => r?.probability === 'HIGH' || r?.probability === 'MEDIUM')
      .map((r) => `${String(r.category || '').replace('HARM_CATEGORY_', '')}:${r.probability}`);
    const parts = [
      finishReason && `finishReason=${finishReason}`,
      blockReason && `blockReason=${blockReason}`,
      highRatings.length > 0 && `safety=[${highRatings.join(',')}]`,
    ].filter(Boolean);
    return {
      finishReason,
      blockReason,
      summary: parts.join(', ') || 'empty parts',
    };
  };

  const tryModelOnce = async (candidateModel, allowThinkingTune = true) => {
    const startMs = Date.now();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const tunedBody = buildRequestBodyForModel(requestBody, candidateModel, allowThinkingTune);

    // Emit periodic progress logs so UI/CI logs visibly report progress during long Gemini calls
    const heartbeatTimer = setInterval(() => {
      const waitSec = Math.round((Date.now() - startMs) / 1000);
      const hbMsg = `⏳ ${stepLabel}: กำลังรอผลจากโมเดล "${candidateModel}" (${waitSec}s)...`;
      if (logger) void logger.log(hbMsg, { toDb: true });
      else console.log(hbMsg);
    }, 18000);

    let res;
    try {
      res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: tunedBody,
        },
        4,
        4000,
        GEMINI_REQUEST_TIMEOUT_MS,
        { retryOnTimeout: false, rateLimitDelayMs: 8000 }
      );
    } catch (reqErr) {
      clearInterval(heartbeatTimer);
      lastEmptyReason = reqErr?.name === 'TimeoutError' ? `หมดเวลา ${Math.round(GEMINI_REQUEST_TIMEOUT_MS / 1000)}s` : reqErr.message;
      const msg = `⚠️ ${stepLabel}: โมเดล "${candidateModel}" ขัดข้อง/หมดเวลา (${lastEmptyReason}) — สลับไปลองโมเดลสำรอง...`;
      if (logger) await logger.log(msg, { level: 'warn', toDb: true });
      else console.warn(msg);
      return null;
    } finally {
      clearInterval(heartbeatTimer);
    }

    if (res.ok) {
      const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n')?.trim();
      if (!text) {
        const diag = inspectEmptyDiagnostic(data);
        lastEmptyReason = diag.summary;
        const msg = `⚠️ ${stepLabel}: โมเดล "${candidateModel}" ไม่ส่งข้อความกลับมา (${diag.summary}) — สลับไปลองโมเดลสำรอง...`;
        if (logger) await logger.log(msg, { level: 'warn', toDb: true });
        else console.warn(msg);
        return null;
      }
      if (validateText) {
        const invalidReason = validateText(text);
        if (invalidReason) {
          lastEmptyReason = invalidReason;
          const msg = `⚠️ ${stepLabel}: โมเดล "${candidateModel}" ส่งผลไม่ตรงเงื่อนไข (${invalidReason}) — สลับไปลองโมเดลสำรอง...`;
          if (logger) await logger.log(msg, { level: 'warn', toDb: true });
          else console.warn(msg);
          return null;
        }
      }
      if (logger) {
        await logger.log(`⚡ ${stepLabel}: โมเดล "${candidateModel}" ตอบกลับใน ${elapsedSec}s`, { toDb: false });
      }
      return { text, modelUsed: candidateModel, elapsedSec };
    }

    lastStatus = res.status;
    lastErrorText = await res.text();
    if (allowThinkingTune && res.status === 400 && /thinking/i.test(lastErrorText)) {
      return tryModelOnce(candidateModel, false);
    }
    // Fall back across models on 404 (deprecated model), 429 (quota), or 5xx (503 high demand / transient backend error)
    if (res.status === 404 || res.status === 429 || res.status >= 500) {
      const msg = `⚠️ ${stepLabel}: โมเดล "${candidateModel}" ตอบกลับ HTTP ${res.status} — สลับไปลองโมเดลสำรอง...`;
      if (logger) await logger.log(msg, { level: 'warn', toDb: true });
      else console.warn(msg);
      return null;
    }
    throw new Error(`Gemini API Error (${res.status}): ${lastErrorText.slice(0, 400)}`);
  };

  for (const candidateModel of candidates) {
    const result = await tryModelOnce(candidateModel);
    if (result) return result;
  }

  const discoveredModels = await discoverAvailableGeminiModels(new Set(candidates));
  for (const discoveredModel of discoveredModels) {
    console.log(`🔄 Trying discovered available model from ListModels: ${discoveredModel}`);
    const result = await tryModelOnce(discoveredModel);
    if (result) return result;
  }

  if (lastEmptyReason && !lastStatus) {
    const err = new Error(`Gemini ไม่ส่งเนื้อหาคำบรรยายกลับมา (${lastEmptyReason})`);
    err.code = 'GEMINI_EMPTY';
    err.reason = lastEmptyReason;
    throw err;
  }
  if (lastEmptyReason && lastStatus) {
    const err = new Error(`ทุกโมเดลไม่สามารถสร้างคำบรรยายได้ (${lastEmptyReason}; HTTP ${lastStatus})`);
    err.code = 'GEMINI_EMPTY';
    err.reason = `${lastEmptyReason} / HTTP ${lastStatus}`;
    throw err;
  }

  throw new Error(`Gemini API Error (${lastStatus}): ${lastErrorText.slice(0, 400)}`);
}

const GEMINI_SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'BLOCK_NONE' },
];

function hasAcceptableThaiTranslation(textSample) {
  const sc = countScriptChars(textSample);
  const nonLatinForeign = sc.cjkCount + sc.kanaCount + sc.hangulCount;
  if ((sc.thaiCount === 0 && sc.foreignTotal >= 4) || (nonLatinForeign >= 10 && sc.thaiCount <= Math.floor(nonLatinForeign * 0.25))) {
    return 'ผลลัพธ์ยังคงเป็นภาษาต่างประเทศ (ยังไม่แปลเป็นไทย)';
  }
  return null;
}

async function translateCuesToThaiWithGemini(
  cuesBatch,
  detectedLangName,
  modelName,
  customPrompt,
  { chunkInfo = '', logger = null, before = [], after = [] } = {}
) {
  const items = cuesBatch.map((cue, idx) => ({
    id: idx + 1,
    clip_start_seconds: cue.startMs / 1000,
    text: cue.text.trim(),
  }));
  const prompt = [
    SUBTITLE_THAI_TRANSLATE_PROMPT,
    'คงคำอุทาน คำลังเล คำพูดซ้ำ และการแก้คำกลางประโยคไว้ในคำแปลตามต้นฉบับ',
    `ภาษาต้นฉบับ: ${detectedLangName}`,
    customPrompt ? `คำสั่งเพิ่มเติมจากผู้ใช้งาน:\n${customPrompt}` : '',
    'แปลเฉพาะข้อความของแต่ละ id ห้ามเติมเหตุการณ์ บทพูด หรือขยายข้อความที่ไม่สมบูรณ์ ใช้บริบทช่วยเลือกความหมายเท่านั้น ห้ามนำคำจากคิวอื่นมาเติม',
    `บริบทก่อนและหลัง (อ่านประกอบ): ${JSON.stringify({ before, after })}`,
    `คิวที่ต้องแปล: ${JSON.stringify(items)}`,
  ].filter(Boolean).join('\n\n');

  const requestBody = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          translations: {
            type: 'ARRAY',
            minItems: items.length,
            maxItems: items.length,
            items: {
              type: 'OBJECT',
              properties: { id: { type: 'INTEGER' }, text: { type: 'STRING' } },
              required: ['id', 'text'],
            },
          },
        },
        required: ['translations'],
      },
    },
    safetySettings: GEMINI_SAFETY_SETTINGS,
  });

  const readTranslations = (text) => {
    const translations = parseJsonResponseSafe(text)?.translations;
    if (!Array.isArray(translations) || translations.length !== items.length) return null;
    const byId = new Map();
    for (const item of translations) {
      const id = item?.id;
      if (!Number.isInteger(id) || id < 1 || id > items.length || byId.has(id) || typeof item.text !== 'string') return null;
      const clean = applyOriginalSpeakerLabels(items[id - 1].text, item.text);
      if (!clean) return null;
      byId.set(id, clean);
    }
    return byId;
  };

  const { text } = await callGeminiWithFallback(
    requestBody, modelName, logger, chunkInfo ? `แปลไทย ${chunkInfo}` : 'แปลไทย',
    {
      purpose: 'translate',
      validateText: (value) => {
        const byId = readTranslations(value);
        if (!byId) return 'คำแปลมี id ขาด ซ้ำ ข้อความว่าง หรือจำนวนบรรทัดไม่ตรงกับป้ายผู้พูด';
        const speech = [...byId.values()].flatMap((cue) => cue.split('\n'))
          .map((line) => line.replace(TRANSLATED_SPEAKER_PREFIX, '')).join(' ');
        return hasAcceptableThaiTranslation(speech);
      },
    }
  );
  const byId = readTranslations(text);
  return cuesBatch.map((cue, index) => ({ ...cue, text: byId.get(index + 1) }));
}

async function buildAsrAudioChunks(
  seekAudioPath,
  tempDir,
  audioDurationSec,
  logger,
  { skipChunkIndexes = new Set(), ranges } = {}
) {
  const totalChunks = ranges?.length ?? Math.ceil(audioDurationSec / ASR_CHUNK_SECONDS);
  const toSliceCount = totalChunks - Array.from(skipChunkIndexes).filter((idx) => idx >= 1 && idx <= totalChunks).length;
  if (totalChunks > 1) await logger.log(
    toSliceCount < totalChunks
      ? `✂️ คลิปยาว ${formatDurationShort(audioDurationSec)} — เตรียมตัดเฉพาะ ${toSliceCount}/${totalChunks} ช่วงที่เหลือ (ข้าม ${totalChunks - toSliceCount} ช่วงจาก Checkpoint)`
      : `✂️ คลิปยาว ${formatDurationShort(audioDurationSec)} — แบ่งเสียงออกเป็น ${totalChunks} ช่วง (ช่วงละไม่เกิน ${ASR_CHUNK_SECONDS / 60} นาที สำหรับ ${TRANSCRIBE_MODEL} ASR)`,
    { toDb: true }
  );

  const chunks = [];
  for (let i = 0; i < totalChunks; i++) {
    const chunkIndex = i + 1;
    const startSec = ranges?.[i].startSec ?? i * ASR_CHUNK_SECONDS;
    const endSec = ranges?.[i].endSec ?? Math.min(startSec + ASR_CHUNK_SECONDS, audioDurationSec);
    const lenSec = Number((endSec - startSec).toFixed(3));
    if (skipChunkIndexes.has(chunkIndex)) {
      chunks.push({
        index: chunkIndex,
        total: totalChunks,
        startSec,
        endSec,
        path: null,
        skipped: true,
      });
      continue;
    }

    const chunkPath = path.join(tempDir, `chunk_${String(chunkIndex).padStart(3, '0')}.mp3`);
    await sliceAudioToMp3Chunk(seekAudioPath, startSec, lenSec, chunkPath, {
      stepLabel: `ตัดช่วงเสียง ${chunkIndex}/${totalChunks}`,
      logger,
      logIntervalMs: 8000,
    });

    chunks.push({
      index: chunkIndex,
      total: totalChunks,
      startSec,
      endSec,
      path: chunkPath,
      skipped: false,
    });
  }

  return chunks;
}

async function runWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) break;
        results[index] = await workerFn(items[index], index);
      }
    })
  );
  return results;
}

function stripSpeakerTags(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(SOURCE_SPEAKER_PREFIX, '').trim())
    .filter(Boolean)
    .join('\n');
}

function localizeThaiSpeakerTags(text) {
  return applyOriginalSpeakerLabels(text, text) || stripSpeakerTags(text);
}

function parseAndValidateLlmChunkCues(rawText, chunk, sourceLangMeta) {
  const parsed = parseJsonResponseSafe(rawText);
  if (!parsed || !Array.isArray(parsed.cues)) {
    return { error: 'โครงสร้าง JSON cues ไม่ถูกต้อง' };
  }

  const chunkDurationSec = Math.max(0.5, Number(chunk.endSec - chunk.startSec) || ASR_CHUNK_SECONDS);
  const offsetMs = Math.round(chunk.startSec * 1000);
  const maxChunkMs = Math.round(chunkDurationSec * 1000);
  const rawCues = [];

  for (const item of parsed.cues) {
    if (!item || typeof item !== 'object') continue;
    const rawStart = Number(item.start_sec);
    const rawEnd = Number(item.end_sec);
    const cleanBody = sanitizeCueText(String(item.text || '').replace(/\s*\n+\s*/g, ' ').trim());
    if (!cleanBody) continue;
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    if (rawStart < -0.5 || rawStart > chunkDurationSec + 1.5) continue;

    const clampedStartMs = Math.max(0, Math.min(maxChunkMs - 50, Math.round(rawStart * 1000)));
    const clampedEndMs = Math.min(maxChunkMs, Math.max(clampedStartMs + 150, Math.round(rawEnd * 1000)));
    const speakerRaw = String(item.speaker || '').trim().toUpperCase();
    const validSpeaker = /^(M[12]?|F[12]?)$/.test(speakerRaw) ? speakerRaw : '';
    const textWithSpeaker =
      validSpeaker && !SOURCE_SPEAKER_PREFIX.test(cleanBody)
        ? `[${validSpeaker}] ${cleanBody}`
        : cleanBody;

    rawCues.push({
      startMs: offsetMs + clampedStartMs,
      endMs: offsetMs + clampedEndMs,
      text: textWithSpeaker,
    });
  }

  rawCues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const cues = [];
  for (const cue of rawCues) {
    const prev = cues[cues.length - 1];
    if (prev && cue.startMs < prev.endMs) {
      if (cue.startMs > prev.startMs + 120) {
        prev.endMs = cue.startMs;
      } else {
        cue.startMs = prev.endMs;
        cue.endMs = Math.max(cue.startMs + 150, cue.endMs);
      }
    }
    cues.push(cue);
  }

  // Script sanity guard when user explicitly locked the source spoken language
  if (sourceLangMeta && cues.length > 0) {
    const sampleText = cues.map((c) => stripSpeakerTags(c.text)).join(' ');
    const sc = countScriptChars(sampleText);
    const nonLatinForeign = sc.cjkCount + sc.kanaCount + sc.hangulCount;

    if (sourceLangMeta.isThai) {
      if (nonLatinForeign >= 8 && sc.thaiCount === 0) {
        return { error: 'ผลถอดเสียงเป็นภาษาต่างประเทศทั้งที่ตั้งค่าภาษาไทย' };
      }
    } else if (sc.thaiCount >= 10 && sc.foreignTotal <= Math.floor(sc.thaiCount * 0.25)) {
      return { error: `ผลถอดเสียงถูกแปลเป็นภาษาไทยแทนที่จะถอดเป็น${sourceLangMeta.shortLabel}` };
    }
  }

  const detectedCode = normalizeVideoLanguageCode(parsed.detected_lang_code || '');
  const detectedName = String(parsed.detected_lang_name || '').trim();
  return { cues, detectedCode, detectedName };
}

async function transcribeChunkWithGeminiLlm(chunk, sourceLangMeta, customPrompt, logger) {
  const chunkDurationSec = Number(Math.max(1, chunk.endSec - chunk.startSec).toFixed(2));
  const range = `${chunk.index}/${chunk.total} (${formatDurationShort(chunk.startSec)}–${formatDurationShort(chunk.endSec)})`;
  const audioBuffer = await fs.promises.readFile(chunk.path);
  const base64Audio = audioBuffer.toString('base64');

  const languageInstruction = sourceLangMeta
    ? [
        `The primary spoken language in this audio is ${sourceLangMeta.englishName} (${sourceLangMeta.label}, code: "${sourceLangMeta.code}").`,
        `Transcribe ONLY actual spoken dialogue verbatim in ${sourceLangMeta.englishName} using its native script.`,
        'Do NOT translate into any other language.',
      ].join(' ')
    : [
        'Identify the primary spoken language in this audio (set detected_lang_code as BCP-47 like "th", "ja", "en", "zh", "ko" and detected_lang_name).',
        'Transcribe ONLY actual spoken dialogue verbatim in its original spoken language and native script. Do NOT translate.',
      ].join(' ');

  const prompt = [
    'You are a precision speech-to-subtitle transcription engine for video closed captions.',
    languageInstruction,
    `This short audio clip is ${chunkDurationSec} seconds long (timestamps MUST be relative to this clip: 0.0 to ${chunkDurationSec}).`,
    'Rules:',
    '- Return JSON matching the schema with a "cues" array.',
    '- Transcribe ONLY clearly recognizable spoken words verbatim (including natural short replies).',
    '- Do NOT guess, force, or invent dialogue from silence, faint background noise, cloth rustling, music, breathing, or moaning. If there is no clear spoken dialogue, return {"cues": []}.',
    '- Split speech into concise subtitle cues of 1 to 5 seconds each (around 15–55 characters max per cue) with tight, accurate start_sec and end_sec.',
    '- Timestamps must be strictly chronological with end_sec > start_sec and never exceed clip duration.',
    '- Set "speaker" to "M" (male), "F" (female), "M1"/"M2"/"F1"/"F2" when clearly distinguishable by voice, otherwise "".',
    customPrompt ? `Additional user instructions:\n${customPrompt}` : '',
  ].filter(Boolean).join('\n');

  const schemaProps = {
    cues: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          start_sec: { type: 'NUMBER' },
          end_sec: { type: 'NUMBER' },
          speaker: { type: 'STRING' },
          text: { type: 'STRING' },
        },
        required: ['start_sec', 'end_sec', 'text'],
      },
    },
  };
  const requiredFields = ['cues'];
  if (!sourceLangMeta) {
    schemaProps.detected_lang_code = { type: 'STRING' };
    schemaProps.detected_lang_name = { type: 'STRING' };
    requiredFields.push('detected_lang_code', 'detected_lang_name');
  }

  const requestBody = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'audio/mp3', data: base64Audio } },
          { text: prompt },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: schemaProps,
        required: requiredFields,
      },
    },
    safetySettings: GEMINI_SAFETY_SETTINGS,
  });

  const { text, modelUsed } = await callGeminiWithFallback(
    requestBody,
    TRANSCRIBE_LLM_MODEL,
    logger,
    `ถอดเสียง ${range}`,
    {
      purpose: 'transcribe',
      validateText: (value) => parseAndValidateLlmChunkCues(value, chunk, sourceLangMeta).error || null,
    }
  );
  const validated = parseAndValidateLlmChunkCues(text, chunk, sourceLangMeta);
  return { ...validated, modelUsed };
}

function resolveLanguageFromTranscript(allCues, chunkLangVotes, logger) {
  const plainText = allCues.map((c) => stripSpeakerTags(c.text)).join(' ');
  const sc = countScriptChars(plainText);

  if (sc.thaiCount >= 6 && sc.thaiCount >= sc.foreignTotal) {
    return getVideoLanguage('th');
  }
  if (sc.kanaCount >= 3) {
    return getVideoLanguage('ja');
  }
  if (sc.hangulCount >= 3) {
    return getVideoLanguage('ko');
  }
  if (sc.cjkCount >= 6 && sc.kanaCount === 0) {
    return getVideoLanguage('zh');
  }

  const tally = new Map();
  for (const code of chunkLangVotes) {
    if (!code || code === 'none') continue;
    tally.set(code, (tally.get(code) || 0) + 1);
  }
  let topCode = '';
  let topCount = 0;
  for (const [code, count] of tally.entries()) {
    if (count > topCount) {
      topCode = code;
      topCount = count;
    }
  }
  const voted = getVideoLanguage(topCode);
  if (voted && !voted.isNone) return voted;

  if (logger) {
    void logger.log('⚠️ ไม่พบภาษาตั้งต้นชัดเจน — ใช้ภาษาอังกฤษ (en) เป็นค่าตั้งต้นสำหรับต้นฉบับ', { level: 'warn', toDb: true });
  }
  return getVideoLanguage('en');
}

async function loadSubtitleCheckpointFromOneDrive(driveId, streamFolderId) {
  try {
    const res = await getGraphFile(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(streamFolderId)}:/${encodeURIComponent(SUBTITLE_CHECKPOINT_FILE)}:/content`
    );
    if (!res) return null;
    return await res.json();
  } catch (err) {
    console.warn('[Checkpoint load warning]:', err.message);
    return null;
  }
}

async function saveSubtitleCheckpointToOneDrive(driveId, streamFolderId, tempDir, checkpoint) {
  const checkpointPath = path.join(tempDir, SUBTITLE_CHECKPOINT_FILE);
  await fs.promises.writeFile(checkpointPath, JSON.stringify(checkpoint), 'utf8');
  await uploadSmallOrChunkedFile(
    driveId,
    streamFolderId,
    SUBTITLE_CHECKPOINT_FILE,
    checkpointPath,
    'application/json; charset=utf-8'
  );
}

async function deleteSubtitleCheckpointOnOneDrive(driveId, streamFolderId) {
  try {
    const res = await fetchWithRetry(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(streamFolderId)}:/${encodeURIComponent(SUBTITLE_CHECKPOINT_FILE)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${await getGraphToken()}` },
      },
      2,
      1500,
      20000
    );
    if (!res.ok && res.status !== 404) {
      console.warn(`[Checkpoint delete warning]: HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn('[Checkpoint delete warning]:', err.message);
  }
}

async function generateSubtitlesWithGemini(
  seekAudioPath,
  sourceLangMeta,
  customPrompt,
  tempDir,
  audioDurationSec,
  logger,
  { driveId = '', streamFolderId = '', vidNum = 0, existing = null } = {}
) {
  if (!GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY');
  if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) throw new Error('Cannot determine audio duration');

  await logger.log('ตรวจเสียงพูดและเสียงเบาด้วย Silero VAD', { toDb: true });
  const intervals = await detectSpeech(seekAudioPath);
  const freshRanges = speechChunks(intervals, audioDurationSec, ASR_CHUNK_SECONDS);
  const langCode = sourceLangMeta?.code || '';
  const langLabel = sourceLangMeta ? sourceLangMeta.label : 'ตรวจอัตโนมัติ';

  let existingCp = null;
  if (!existing && driveId && streamFolderId) {
    if (RESUME_MODE === 'fresh') {
      await deleteSubtitleCheckpointOnOneDrive(driveId, streamFolderId);
    } else {
      existingCp = await loadSubtitleCheckpointFromOneDrive(driveId, streamFolderId);
    }
  }

  const resumePlan = resolveAsrCheckpointResume({
    resumeMode: existing ? 'gaps' : RESUME_MODE,
    existingCheckpoint: existingCp,
    freshRanges,
    model: TRANSCRIBE_MODEL,
    chunkSeconds: ASR_CHUNK_SECONDS,
    sourceLanguage: langCode,
    audioDurationSec,
  });

  if (resumePlan.preserveExisting) {
    const savedSummary = summarizeCheckpoint(
      resumePlan.checkpoint,
      resumePlan.checkpoint?.totalChunks,
      audioDurationSec
    );
    const preserveErr = new Error(
      `Checkpoint เดิมไม่เข้ากับช่วงเสียงที่คำนวณใหม่ จึงไม่เขียนทับความคืบหน้า ${savedSummary.completedChunks}/${savedSummary.totalChunks} ช่วง`
    );
    preserveErr.subtitleContext = {
      phase: 'asr',
      model: TRANSCRIBE_MODEL,
      translateModel: TRANSLATE_MODEL,
      sourceLanguage: langCode,
      sourceLanguageLabel: langLabel,
      completedChunks: savedSummary.completedChunks,
      totalChunks: savedSummary.totalChunks,
      nextChunkIndex: savedSummary.nextChunkIndex,
      completedDurationSec: savedSummary.completedDurationSec,
      totalDurationSec: savedSummary.totalDurationSec,
      cuesCount: savedSummary.cuesCount,
      hasCheckpoint: savedSummary.completedChunks > 0,
      resumedFromChunk: 0,
    };
    throw preserveErr;
  }

  const ranges = resumePlan.ranges;
  const totalChunks = resumePlan.totalChunks;
  if (!totalChunks) throw new Error('ไม่พบเสียงพูดในคลิปสำหรับสร้างซับไตเติล');

  let checkpoint = resumePlan.checkpoint
    ? { ...resumePlan.checkpoint, ranges, totalChunks }
    : createEmptyCheckpoint({
        videoId: vidNum,
        model: TRANSCRIBE_MODEL,
        chunkSeconds: ASR_CHUNK_SECONDS,
        sourceLanguage: langCode,
        audioDurationSec,
        totalChunks,
        ranges,
      });
  let resumedFromChunk = 0;

  if (!existing && RESUME_MODE === 'fresh') {
    await logger.log(`🔄 โหมดเริ่มใหม่ตั้งแต่ต้น — ล้าง Checkpoint เก่าและเริ่มถอดเสียงช่วง 1/${totalChunks}`, { toDb: true });
  } else if (resumePlan.action === 'resume') {
    const cpSummary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
    resumedFromChunk = cpSummary.nextChunkIndex || totalChunks;
    if (resumePlan.reusedSavedRanges && freshRanges.length !== totalChunks) {
      await logger.log(
        `♻️ ใช้ช่วงเสียงจาก Checkpoint เดิม ${totalChunks} ช่วง แทนผล VAD ใหม่ ${freshRanges.length} ช่วง เพื่อไม่ให้ความคืบหน้าคลาดเคลื่อน`,
        { toDb: true }
      );
    }
    if (cpSummary.remainingChunks === 0) {
      await logger.log(
        `♻️ พบ Checkpoint เดิมที่ถอดเสียงครบแล้วทั้ง ${totalChunks}/${totalChunks} ช่วง (${cpSummary.cuesCount} ประโยค) — ข้ามการถอดเสียงและเริ่มขั้นตอนแปลภาษาทันที!`,
        { level: 'success', toDb: true }
      );
    } else {
      await logger.log(
        `♻️ พบ Checkpoint เดิมบน OneDrive (ถอดเสียงไว้แล้ว ${cpSummary.completedChunks}/${totalChunks} ช่วง • ${cpSummary.cuesCount} ประโยค) — สานต่อจากช่วงที่ ${cpSummary.nextChunkIndex}/${totalChunks}!`,
        { level: 'success', toDb: true }
      );
    }
  }

  const skipChunkIndexes = new Set(
    Object.keys(checkpoint.chunks || {})
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= totalChunks)
  );

  const chunks = existing ? [] : await buildAsrAudioChunks(seekAudioPath, tempDir, audioDurationSec, logger, {
    skipChunkIndexes, ranges,
  });

  const buildProgressMeta = (phase, overrides = {}) => {
    const summary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
    return {
      state: 'running',
      phase,
      model: TRANSCRIBE_MODEL,
      translateModel: TRANSLATE_MODEL,
      sourceLanguage: langCode,
      sourceLanguageLabel: langLabel,
      completedChunks: summary.completedChunks,
      totalChunks: summary.totalChunks,
      nextChunkIndex: summary.nextChunkIndex,
      completedDurationSec: summary.completedDurationSec,
      totalDurationSec: summary.totalDurationSec,
      cuesCount: summary.cuesCount,
      hasCheckpoint: summary.completedChunks > 0,
      checkpointFile: SUBTITLE_CHECKPOINT_FILE,
      resumedFromChunk,
      issue: null,
      ...overrides,
    };
  };

  if (vidNum) {
    await saveSubtitleMeta(vidNum, buildProgressMeta('asr'));
  }

  let lastTranscribeStartedAt = -Infinity;
  const pacedTranscribeRequest = async (url, ...args) => {
    if (!url.endsWith('/v1beta/interactions')) return fetchWithRetry(url, ...args);
    const waitMs = TRANSCRIBE_INTERVAL_MS - (performance.now() - lastTranscribeStartedAt);
    if (waitMs > 0) {
      await logger.log(`⏳ เว้น ${Math.ceil(waitMs / 1000)} วินาทีตามโควตา ${TRANSCRIBE_MODEL} (150 RPM / 1M TPM)...`, { toDb: true });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastTranscribeStartedAt = performance.now();
    return fetchWithRetry(url, ...args);
  };

  const persistCheckpointSafe = async () => {
    if (!driveId || !streamFolderId) return false;
    const summary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
    if (summary.completedChunks <= 0) return false;
    checkpoint.completedChunks = summary.completedChunks;
    checkpoint.updatedAt = new Date().toISOString();
    try {
      await saveSubtitleCheckpointToOneDrive(driveId, streamFolderId, tempDir, checkpoint);
      return true;
    } catch (cpErr) {
      console.warn('[Checkpoint save warning]:', cpErr.message);
      return false;
    }
  };

  for (const chunk of chunks) {
    if (chunk.skipped || checkpoint.chunks[String(chunk.index)]) continue;

    const clockRange = `${formatDurationShort(chunk.startSec)}–${formatDurationShort(chunk.endSec)}`;
    const range = `${chunk.index}/${chunk.total} (${clockRange})`;
    await logger.log(
      `🎙️ [1/2] ${TRANSCRIBE_MODEL} (${sourceLangMeta ? sourceLangMeta.shortLabel : 'auto'}): ${range}`,
      { toDb: true }
    );

    let cues;
    let subChunkSeq = 0;
    try {
      cues = await transcribeWithAutoSplit({
        minSplitSec: 20,
        startSec: chunk.startSec,
        endSec: chunk.endSec,
        readAudio: () => fs.promises.readFile(chunk.path),
        sliceSubChunk: async (subStart, subEnd) => {
          subChunkSeq += 1;
          const subPath = path.join(
            tempDir,
            `chunk_${String(chunk.index).padStart(3, '0')}_sub_${subChunkSeq}.mp3`
          );
          const subLen = Math.max(0.5, Number((subEnd - subStart).toFixed(3)));
          await sliceAudioToMp3Chunk(seekAudioPath, subStart, subLen, subPath, {
            stepLabel: `ตัดช่วงย่อย ${formatDurationShort(subStart)}–${formatDurationShort(subEnd)}`,
            logger,
            logIntervalMs: 8000,
          });
          return {
            readAudio: () => fs.promises.readFile(subPath),
            cleanup: () => fs.promises.unlink(subPath).catch(() => {}),
          };
        },
        transcribe: (audio, offsetMs) =>
          transcribeAudio(audio, offsetMs, GEMINI_API_KEY, pacedTranscribeRequest, {
            languageCode: sourceLangMeta?.bcp47 || '',
          }),
        onSplit: async ({ startSec: s, midSec: m, endSec: e, reason }) => {
          await logger.log(
            `⚠️ ช่วง ${range} ถอดเสียงไม่ครบ (${reason}) — แบ่งย่อย ${formatDurationShort(s)}–${formatDurationShort(e)} ที่ ${formatDurationShort(m)} เพื่อถอดใหม่โดยอัตโนมัติ`,
            { level: 'warn', toDb: true }
          );
        },
        onPartialFallback: async ({ startSec: s, endSec: e, recoveredCount, reason }) => {
          await logger.log(
            `⚠️ ช่วงย่อย ${formatDurationShort(s)}–${formatDurationShort(e)} ยังไม่สมบูรณ์ (${reason}) — เก็บคำบรรยายที่ถอดได้ ${recoveredCount} ประโยคแล้วดำเนินการต่อ`,
            { level: 'warn', toDb: true }
          );
        },
      });
    } catch (chunkErr) {
      const savedCp = await persistCheckpointSafe();
      const summary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
      chunkErr.subtitleContext = {
        phase: 'asr',
        model: chunkErr.model || TRANSCRIBE_MODEL,
        translateModel: TRANSLATE_MODEL,
        sourceLanguage: langCode,
        sourceLanguageLabel: langLabel,
        chunkIndex: chunk.index,
        totalChunks: chunk.total,
        chunkRange: clockRange,
        completedChunks: summary.completedChunks,
        nextChunkIndex: summary.nextChunkIndex,
        completedDurationSec: summary.completedDurationSec,
        totalDurationSec: summary.totalDurationSec,
        cuesCount: summary.cuesCount,
        hasCheckpoint: savedCp || summary.completedChunks > 0,
        resumedFromChunk,
      };
      throw chunkErr;
    }

    const rawCount = cues.length;
    cues = alignSpeech(cues.map(cue => ({
      ...cue, startMs: Math.max(cue.startMs, Math.round(chunk.startSec * 1000)),
      endMs: Math.min(cue.endMs, Math.round(chunk.endSec * 1000)),
    })), intervals);
    if (rawCount > cues.length) await logger.log(`VAD ตัดซับที่ไม่ตรงเสียงพูด ${rawCount - cues.length} คิว`, { toDb: true });
    checkpoint.chunks[String(chunk.index)] = {
      startSec: chunk.startSec,
      endSec: chunk.endSec,
      cues,
    };
    const summary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
    checkpoint.completedChunks = summary.completedChunks;
    checkpoint.updatedAt = new Date().toISOString();

    await persistCheckpointSafe();
    if (vidNum) {
      await saveSubtitleMeta(vidNum, buildProgressMeta('asr'));
    }

    await logger.log(
      `✅ [1/2] ถอดเสียงช่วง ${range} สำเร็จ (${cues.length} ประโยค • ${TRANSCRIBE_MODEL} • คืบหน้า ${summary.completedChunks}/${chunks.length})`,
      { toDb: true }
    );
  }

  const firstPass = existing?.original ?? alignSpeech(fitGeneratedCueTiming(
    throttleInterjectionStreaks(flattenCheckpointCues(checkpoint, totalChunks)),
    Math.round(audioDurationSec * 1000)
  ), intervals);
  const recovered = await recoverSpeech({
    file: seekAudioPath, intervals, cues: firstPass, durationMs: Math.round(audioDurationSec * 1000),
    languageCode: sourceLangMeta?.bcp47 || '', apiKey: GEMINI_API_KEY, request: pacedTranscribeRequest, logger,
    onProgress: (done, total, added) => vidNum && saveSubtitleMeta(vidNum, buildProgressMeta('recovery', {
      completedChunks: done, totalChunks: total, cuesCount: firstPass.length + added,
      recoveredCount: added, nextChunkIndex: done + 1,
    })),
  });
  const merge = (base, additions) => [...base, ...additions].sort((a,b) => a.startMs - b.startMs);
  const allOriginalCues = merge(firstPass, recovered);
  const chunkLangVotes = [];
  const usedTranscribeModel = TRANSCRIBE_MODEL;

  if (!allOriginalCues.length) {
    const emptyErr = new Error('ไม่พบเสียงพูดในคลิปสำหรับสร้างซับไตเติล');
    emptyErr.subtitleContext = {
      phase: 'asr',
      model: TRANSCRIBE_MODEL,
      translateModel: TRANSLATE_MODEL,
      sourceLanguage: langCode,
      sourceLanguageLabel: langLabel,
      totalChunks,
      completedChunks: totalChunks,
      totalDurationSec: Math.round(audioDurationSec),
      completedDurationSec: Math.round(audioDurationSec),
      cuesCount: 0,
      hasCheckpoint: false,
      resumedFromChunk,
    };
    throw emptyErr;
  }

  const dominantLang = sourceLangMeta || resolveLanguageFromTranscript(allOriginalCues, chunkLangVotes, logger);
  await logger.log(
    `🗣️ ภาษาต้นฉบับที่ใช้งาน: ${dominantLang.label} (${dominantLang.code}) • ถอดได้ทั้งหมด ${allOriginalCues.length} ประโยค`,
    { level: 'success', toDb: true }
  );

  if (dominantLang.isThai) {
    const cleanThaiCues = allOriginalCues.map((cue) => existing && !recovered.includes(cue) ? cue : ({
      ...cue,
      text: localizeThaiSpeakerTags(cue.text),
    }));
    const thaiOriginalSrt = cuesToSrt(cleanThaiCues);
    await logger.log(
      `🇹🇭 เสียงพูดภาษาไทยล้วน (${cleanThaiCues.length} ประโยค) -> จบที่ 1 แทร็กภาษาไทยต้นฉบับ`,
      { level: 'success', toDb: true }
    );
    return {
      isThai: true,
      detectedLangCode: 'th',
      detectedLangName: 'ไทย',
      originalSrt: thaiOriginalSrt,
      thaiSrt: thaiOriginalSrt,
      totalCues: cleanThaiCues.length,
      totalChunks,
      totalDurationSec: Math.round(audioDurationSec),
      resumedFromChunk,
      modelSummary: usedTranscribeModel,
    };
  }

  // Clean original track (strip internal [M]/[F] hints after using them for Thai translation)
  const displayOriginalCues = allOriginalCues.map((cue) => existing && !recovered.includes(cue) ? cue : ({
    ...cue,
    text: stripSpeakerTags(cue.text) || cue.text,
  }));
  const mergedOriginalSrt = cuesToSrt(displayOriginalCues);

  // Step 2: Non-Thai speech -> Translate batches in parallel to natural Thai while preserving exact timestamps
  if (vidNum) {
    await saveSubtitleMeta(vidNum, buildProgressMeta('translate', {
      completedChunks: totalChunks, cuesCount: allOriginalCues.length, nextChunkIndex: 0,
      completedDurationSec: Math.round(audioDurationSec),
    }));
  }
  await logger.log(
    `🌐 [ขั้นที่ 2/2] เริ่มแปลภาษา "${dominantLang.shortLabel}" (${dominantLang.code}) → ไทย ด้วย ${TRANSLATE_MODEL} (${allOriginalCues.length} ประโยค • ขนาน ${TRANSLATE_CONCURRENCY} ชุด)...`,
    { toDb: true }
  );

  const TRANSLATE_BATCH_MAX_CUES = 65;
  const pending = existing ? recovered : allOriginalCues;
  const translateRange = async (start, end, batchLabel, depth = 0) => {
    const batch = pending.slice(start, end);
    const firstIndex = allOriginalCues.indexOf(batch[0]);
    const afterIndex = allOriginalCues.indexOf(batch.at(-1)) + 1;
    try {
      return await translateCuesToThaiWithGemini(batch, dominantLang.shortLabel || dominantLang.englishName, TRANSLATE_MODEL, customPrompt, {
        chunkInfo: batchLabel,
        logger,
        before: allOriginalCues.slice(Math.max(0, firstIndex - 2), firstIndex).map(({ text }) => text),
        after: allOriginalCues.slice(afterIndex, afterIndex + 2).map(({ text }) => text),
      });
    } catch (error) {
      if (depth >= 2 || batch.length < 2) {
        const wrapped = new Error(`แปล ${batchLabel} ไม่สำเร็จ: ${error.message}`, { cause: error });
        wrapped.httpStatus = error?.httpStatus || 0;
        wrapped.retryAfterSec = error?.retryAfterSec || 0;
        wrapped.isDailyQuotaExceeded = Boolean(error?.isDailyQuotaExceeded);
        wrapped.model = TRANSLATE_MODEL;
        throw wrapped;
      }
      const middle = start + Math.floor(batch.length / 2);
      await logger.log(`⚠️ [ขั้นที่ 2/2] แปล ${batchLabel} ไม่ครบ — แบ่งครึ่งแล้วลองใหม่`, { level: 'warn', toDb: true });
      const left = await translateRange(start, middle, `${batchLabel}-A`, depth + 1);
      const right = await translateRange(middle, end, `${batchLabel}-B`, depth + 1);
      return [...left, ...right];
    }
  };

  const batchRanges = [];
  const batchCount = Math.ceil(pending.length / TRANSLATE_BATCH_MAX_CUES);
  for (let start = 0; start < pending.length; start += TRANSLATE_BATCH_MAX_CUES) {
    const end = Math.min(start + TRANSLATE_BATCH_MAX_CUES, pending.length);
    const batchIndex = Math.floor(start / TRANSLATE_BATCH_MAX_CUES) + 1;
    batchRanges.push({
      start,
      end,
      label: `ชุด ${batchIndex}/${batchCount} (คิว ${start + 1}–${end})`,
    });
  }

  let translatedDone = 0;
  let translatedBatches;
  try {
    translatedBatches = await runWithConcurrency(batchRanges, TRANSLATE_CONCURRENCY, async (b) => {
      await logger.log(`🌐 [ขั้นที่ 2/2] กำลังแปล ${b.label} → ไทย`, { toDb: true });
      const res = await translateRange(b.start, b.end, b.label);
      translatedDone += 1;
      await logger.log(`✅ [ขั้นที่ 2/2] แปล ${b.label} เสร็จแล้ว (${translatedDone}/${batchRanges.length})`, { level: 'success', toDb: true });
      return res;
    });
  } catch (translateErr) {
    const summary = summarizeCheckpoint(checkpoint, totalChunks, audioDurationSec);
    translateErr.subtitleContext = {
      phase: 'translate',
      model: TRANSLATE_MODEL,
      translateModel: TRANSLATE_MODEL,
      sourceLanguage: dominantLang.code || langCode,
      sourceLanguageLabel: dominantLang.label || langLabel,
      totalChunks: summary.totalChunks,
      completedChunks: summary.completedChunks,
      nextChunkIndex: 0,
      completedDurationSec: summary.completedDurationSec,
      totalDurationSec: summary.totalDurationSec,
      cuesCount: summary.cuesCount,
      hasCheckpoint: summary.completedChunks > 0,
      resumedFromChunk,
    };
    throw translateErr;
  }

  const allThaiCues = merge(existing?.thai || [], translatedBatches.flat());

  return {
    isThai: false,
    detectedLangCode: dominantLang.code,
    detectedLangName: dominantLang.shortLabel || dominantLang.englishName,
    originalSrt: mergedOriginalSrt,
    thaiSrt: cuesToSrt(allThaiCues),
    totalCues: allOriginalCues.length,
    totalChunks,
    totalDurationSec: Math.round(audioDurationSec),
    resumedFromChunk,
    modelSummary: usedTranscribeModel === TRANSLATE_MODEL
      ? usedTranscribeModel
      : `${usedTranscribeModel} + ${TRANSLATE_MODEL}`,
  };
}

async function getGraphFile(url) {
  const response = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${await getGraphToken()}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`OneDrive ตอบ HTTP ${response.status} ขณะอ่านไฟล์เสียงหรือวิดีโอ`);
  return response;
}

async function downloadHlsAudioSource(driveId, folderId, masterName, tempDir, logger) {
  const folderUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(folderId)}`;
  const getFile = async (name) => {
    // TubeLock playlists reference files in the same OneDrive folder.
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(m3u8|ts|m4s|mp4|aac)$/i.test(name)) {
      throw new Error('พบชื่อไฟล์ HLS ที่ไม่รองรับ');
    }
    const response = await getGraphFile(`${folderUrl}:/${encodeURIComponent(name)}:/content`);
    if (!response) throw new Error(`ไม่พบไฟล์ HLS ${name} ใน OneDrive`);
    return response;
  };
  let playlist = await (await getFile(masterName)).text();
  const variants = [...playlist.matchAll(/^#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^#\r\n]+)/gm)]
    .map(([, attributes, uri]) => ({
      name: uri.trim(),
      bandwidth: Number(attributes.match(/(?:^|,)BANDWIDTH=(\d+)/)?.[1]) || Infinity,
    }))
    .sort((a, b) => a.bandwidth - b.bandwidth);
  const rendition = variants[0]?.name || masterName;
  if (variants.length) playlist = await (await getFile(rendition)).text();
  if (!/^#EXTM3U\s*$/m.test(playlist) || !/^#EXT-X-ENDLIST\s*$/m.test(playlist)) {
    throw new Error('HLS ยังไม่ครบทั้งคลิป กรุณารอให้แปลงเสร็จก่อนสร้างซับใหม่');
  }
  if (/^#EXT-X-KEY:/m.test(playlist)) throw new Error('ไม่รองรับการสกัดเสียงจาก HLS ที่เข้ารหัส');
  const files = new Set(playlist.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')));
  for (const [, name] of playlist.matchAll(/^#EXT-X-MAP:.*?URI="([^"]+)"/gm)) files.add(name);
  if (!files.size) throw new Error('ไม่พบ segment ใน HLS สำหรับสกัดเสียง');

  await logger.log(`🎵 ไม่พบ audio.mp3 และไฟล์ต้นฉบับ — กำลังอ่าน HLS ${rendition} (${files.size} ไฟล์) เพื่อสกัดเสียง`, { toDb: true });
  const hlsDir = path.join(tempDir, 'audio_hls');
  await fs.promises.mkdir(hlsDir);
  const names = [...files];
  for (let start = 0; start < names.length; start += 6) {
    const results = await Promise.allSettled(names.slice(start, start + 6).map(async (name) => {
      const response = await getFile(name);
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(path.join(hlsDir, name)));
    }));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    const downloaded = Math.min(start + 6, names.length);
    if (downloaded % 60 === 0 || downloaded === names.length) {
      await logger.log(`⬇️ ดาวน์โหลด HLS สำหรับซับ ${downloaded}/${names.length} ไฟล์`, { toDb: true });
    }
  }
  const localPlaylist = path.join(hlsDir, 'input.m3u8');
  await fs.promises.writeFile(localPlaylist, playlist);
  return localPlaylist;
}

async function main() {
  const vidNum = Number(VIDEO_ID);
  const jobId = process.env.SUBTITLE_JOB_ID || '';
  const audioOnly = jobId.endsWith('-audio');
  if (!audioOnly && !jobId.endsWith('-ai') && !jobId.endsWith('-auto')) {
    console.log('ข้ามงานซับที่ไม่มีรหัสงานจากหน้าอัปโหลด');
    return;
  }

  await ensureAudioSubtitleColumns();
  const [video] = audioOnly
    ? await sql`
      UPDATE videos
      SET updated_at = NOW()
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}
        AND audio_status = 'extracting'
      RETURNING id, title, raw_file_name, onedrive_folder_id, master_playlist_path,
        COALESCE(source_language, '') AS source_language
    `
    : await sql`
      UPDATE videos
      SET subtitle_status = 'processing', updated_at = NOW()
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}
        AND subtitle_status = 'extracting' AND audio_status IN ('extracting', 'ready')
      RETURNING id, title, raw_file_name, onedrive_folder_id, master_playlist_path,
        COALESCE(source_language, '') AS source_language
    `;
  if (!video) {
    const [cur] = await sql`
      SELECT subtitle_job_id, subtitle_status, audio_status FROM videos WHERE id = ${vidNum} LIMIT 1
    `;
    console.log(
      `ข้ามงานซับที่เริ่มไปแล้วหรือไม่อยู่ในคิวอัปโหลด (input job=${jobId} | db job=${cur?.subtitle_job_id || 'null'}, sub=${cur?.subtitle_status || 'null'}, audio=${cur?.audio_status || 'null'})`
    );
    return;
  }

  const activeRawName = video.raw_file_name;
  const resolvedLangCode = SOURCE_LANGUAGE_ENV || normalizeVideoLanguageCode(video.source_language || '');
  const sourceLangMeta = getVideoLanguage(resolvedLangCode);
  const thaiTrackLabel = jobId.endsWith('-ai') ? 'ไทย (แปลโดย AI)' : 'ไทย (แปลอัตโนมัติ)';
  const tempDir = path.resolve('./temp_audio_sub', String(vidNum));
  fs.mkdirSync(tempDir, { recursive: true });
  const logger = createWorkerLogger(sql, vidNum, 'sub', 'เสียง & ซับไตเติล AI');

  if (!audioOnly && sourceLangMeta?.isNone) {
    await logger.log('⏭️ ข้ามการสร้างซับอัตโนมัติ (ตั้งค่าภาษาเสียงพูดเป็นไม่มีเสียงพูด)', { toDb: true });
    await sql`
      UPDATE videos
      SET audio_status = CASE WHEN audio_status = 'extracting' THEN 'waiting' ELSE audio_status END,
          subtitle_status = 'waiting',
          updated_at = NOW()
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId};
    `;
    return;
  }

  let activeDriveId = '';
  let activeStreamFolderId = '';
  let currentPhase = 'audio';

  try {
    if (audioOnly) {
      await logger.log(`🎵 เริ่มงานสกัดไฟล์เสียง audio.mp3 อย่างเดียว (วิดีโอ #${vidNum} • ไม่บูตเสียงและไม่ส่งให้ AI)...`, { toDb: true });
    } else {
      const primaryModel = sourceLangMeta?.isThai
        ? TRANSCRIBE_MODEL
        : `${TRANSCRIBE_MODEL} + ${TRANSLATE_MODEL}`;
      const langBanner = sourceLangMeta ? ` • ภาษาตั้งต้น: ${sourceLangMeta.label}` : ' • ภาษา: ตรวจอัตโนมัติ';
      const modeBanner = RESUME_MODE === 'fresh' ? ' • โหมดเริ่มใหม่' : '';
      await logger.log(`🎬 เริ่มงานสกัดเสียงและสร้างซับไตเติล (วิดีโอ #${vidNum}, โมเดล ${primaryModel}${langBanner}${modeBanner})...`, { toDb: true });

      await saveSubtitleMeta(vidNum, {
        state: 'running',
        phase: 'audio',
        model: TRANSCRIBE_MODEL,
        translateModel: TRANSLATE_MODEL,
        sourceLanguage: sourceLangMeta?.code || '',
        sourceLanguageLabel: sourceLangMeta ? sourceLangMeta.label : 'ตรวจอัตโนมัติ',
        completedChunks: 0,
        totalChunks: 0,
        nextChunkIndex: 1,
        completedDurationSec: 0,
        totalDurationSec: 0,
        cuesCount: 0,
        hasCheckpoint: false,
        checkpointFile: SUBTITLE_CHECKPOINT_FILE,
        resumedFromChunk: 0,
        issue: null,
      });
    }

    await logger.log('🔑 กำลังยืนยันตัวตนกับ Microsoft OneDrive...', { toDb: false });
    const driveId = await getUserDriveId();
    const streamFolderId = await ensureStreamFolder(driveId, vidNum);
    activeDriveId = driveId;
    activeStreamFolderId = streamFolderId;

    const localVideoPath = path.join(tempDir, 'input_video.mp4');
    const localAudioPath = path.join(tempDir, 'audio.mp3');
    const seekAudioPath = path.join(tempDir, 'audio_seek_src.wav');
    const existingAudio = await getGraphFile(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${streamFolderId}:/audio.mp3?select=size,@microsoft.graph.downloadUrl`
    );
    let audioSource = localAudioPath;
    let sourceOptions = [];
    let reuseAudio = false;
    if (existingAudio) {
      const audio = await existingAudio.json();
      if (audio.size > 0) {
        await downloadFileWithProgress(audio['@microsoft.graph.downloadUrl'], localAudioPath, {
          label: 'audio.mp3 (คลาวด์เดิม)',
          expectedSizeBytes: Number(audio.size),
          logger,
        });
        reuseAudio = await canReuseSubtitleAudio(localAudioPath);
      }
      if (!reuseAudio) {
        await logger.log('⚠️ อ่านเสียงจาก audio.mp3 เดิมไม่ได้ กำลังสกัดเสียงใหม่จากต้นฉบับหรือ HLS', { toDb: true });
      }
    }
    if (!reuseAudio) {
      await sql`UPDATE videos SET audio_status = 'extracting' WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}`;
      const token = await getGraphToken();
      const rawSource = activeRawName
        ? await locateRawSourceOnOneDrive(token, driveId, activeRawName).catch(() => null)
        : null;
      if (rawSource) {
        await downloadRawSourceFromOneDrive(rawSource, localVideoPath, {
          label: activeRawName,
          logger,
        });
        audioSource = localVideoPath;
      } else {
        audioSource = await downloadHlsAudioSource(
          driveId, video.onedrive_folder_id || streamFolderId,
          path.posix.basename(video.master_playlist_path || 'master.m3u8'), tempDir, logger
        );
        sourceOptions = ['-protocol_whitelist', 'file'];
      }
    }
    if (!audioOnly || !reuseAudio) {
      await prepareSubtitleAudio({
        source: audioSource, sourceOptions,
        seekAudioPath: audioOnly ? null : seekAudioPath,
        cachePath: reuseAudio ? null : localAudioPath,
        durationSec: await probeMediaDuration(audioSource, sourceOptions), logger,
      });
    }
    if (audioSource === localVideoPath) await fs.promises.rm(localVideoPath, { force: true });
    if (sourceOptions.length) await fs.promises.rm(path.dirname(audioSource), { recursive: true, force: true });
    const audioDurationSec = (audioOnly ? 0 : await probeMediaDuration(seekAudioPath)) || await probeMediaDuration(localAudioPath);
    const audioStat = await fs.promises.stat(localAudioPath);
    const audioMB = (audioStat.size / 1048576).toFixed(2);
    if (!reuseAudio) {
      await logger.log(
        audioOnly
          ? `⬆️ กำลังบันทึก audio.mp3 (${audioMB} MB) ลง OneDrive...`
          : `⬆️ กำลังบันทึก audio.mp3 (${audioMB} MB) ลง OneDrive ก่อนถอดซับ...`,
        { toDb: true }
      );
      await uploadSmallOrChunkedFile(driveId, streamFolderId, 'audio.mp3', localAudioPath, 'audio/mpeg');
    }

    await sql`
      UPDATE videos
      SET audio_status = 'ready',
          subtitle_job_id = CASE WHEN ${audioOnly} THEN '' ELSE subtitle_job_id END,
          updated_at = NOW()
      WHERE id = ${vidNum};
    `;
    if (audioOnly) {
      await logger.log(`✅ audio.mp3 (${audioMB} MB) พร้อมใช้งานแล้ว (ข้ามการบูตเสียงและไม่ส่งถอดซับ AI)`, { level: 'success', toDb: true });
      return;
    }
    await logger.log(`✅ audio.mp3 (${audioMB} MB) พร้อมถอดซับ`, { level: 'success', toDb: true });

    // 3. Generate AI Subtitles via Gemini (Strict gemini-3.5-transcribe ASR with OneDrive Checkpoint + gemini-4-neon Translation)
    currentPhase = 'asr';
    let existing = null;
    if (process.env.RESUME_MODE === 'gaps') {
      const [row] = await sql`SELECT subtitle_tracks FROM videos WHERE id = ${vidNum}`;
      const tracks = row.subtitle_tracks;
      const original = tracks?.find(t => t.lang === sourceLangMeta?.code &&
        (t.isOriginal || t.id === 'original' || sourceLangMeta.isThai));
      const thai = tracks?.find(t => t.lang === 'th');
      if (!original || !thai || tracks.length !== (sourceLangMeta.isThai ? 1 : 2)) {
        throw Error('Expected generated original and Thai tracks only');
      }
      existing = { original: readGeneratedTrack(original.srt), thai: readGeneratedTrack(thai.srt), tracks };
      if (existing.original.length !== existing.thai.length || existing.original.some((c,i) =>
        c.startMs !== existing.thai[i].startMs || c.endMs !== existing.thai[i].endMs)) {
        throw Error('Subtitle timings differ');
      }
    }
    const subResult = await generateSubtitlesWithGemini(
      seekAudioPath,
      sourceLangMeta,
      CUSTOM_PROMPT,
      tempDir,
      audioDurationSec,
      logger,
      { driveId, streamFolderId, vidNum, existing }
    );
    currentPhase = 'upload';
    const {
      isThai,
      detectedLangCode,
      detectedLangName,
      thaiSrt,
      originalSrt,
      totalCues,
      totalChunks,
      totalDurationSec,
      resumedFromChunk,
      modelSummary,
    } = subResult;

    const thaiVtt = convertSrtToVtt(thaiSrt);
    const originalVtt = originalSrt ? convertSrtToVtt(originalSrt) : '';

    let tracks = [];
    if (!isThai && originalSrt) {
      tracks = [
        {
          id: 'original',
          label: `${detectedLangName} (ต้นฉบับ)`,
          lang: detectedLangCode,
          isAutoTranslate: false,
          isOriginal: true,
          srt: originalSrt,
          vtt: originalVtt,
        },
        {
          id: 'th',
          label: thaiTrackLabel,
          lang: 'th',
          isAutoTranslate: true,
          isOriginal: false,
          srt: thaiSrt,
          vtt: thaiVtt,
        },
      ];
    } else {
      tracks = [
        {
          id: 'th',
          label: 'ไทย (ต้นฉบับ)',
          lang: 'th',
          isAutoTranslate: false,
          isOriginal: true,
          srt: thaiSrt,
          vtt: thaiVtt,
        },
      ];
    }

    if (existing) {
      const [unchanged] = await sql`SELECT id FROM videos WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}
        AND subtitle_tracks = ${JSON.stringify(existing.tracks)}::jsonb`;
      if (!unchanged) throw Error('Subtitle tracks changed while recovering speech');
      tracks = existing.tracks.map(t => {
        const updated = tracks.find(item => item.lang === t.lang);
        return { ...t, srt: updated.srt, vtt: updated.vtt };
      });
    }
    // Prepare files to upload to OneDrive
    const srtPath = path.join(tempDir, 'subtitles.srt');
    const vttPath = path.join(tempDir, 'subtitles.vtt');
    fs.writeFileSync(srtPath, thaiSrt, 'utf8');
    fs.writeFileSync(vttPath, thaiVtt, 'utf8');

    const uploadPromises = [
      uploadSmallOrChunkedFile(driveId, streamFolderId, 'subtitles.srt', srtPath, 'text/plain; charset=utf-8'),
      uploadSmallOrChunkedFile(driveId, streamFolderId, 'subtitles.vtt', vttPath, 'text/vtt; charset=utf-8'),
    ];

    if (!isThai && originalSrt) {
      const origSrtPath = path.join(tempDir, 'subtitles_original.srt');
      const origVttPath = path.join(tempDir, 'subtitles_original.vtt');
      fs.writeFileSync(origSrtPath, originalSrt, 'utf8');
      fs.writeFileSync(origVttPath, originalVtt, 'utf8');

      uploadPromises.push(
        uploadSmallOrChunkedFile(driveId, streamFolderId, 'subtitles_original.srt', origSrtPath, 'text/plain; charset=utf-8'),
        uploadSmallOrChunkedFile(driveId, streamFolderId, 'subtitles_original.vtt', origVttPath, 'text/vtt; charset=utf-8')
      );
    }

    await logger.log(`⬆️ กำลังอัปโหลดไฟล์ซับไตเติล ${tracks.length} แทร็กขึ้น OneDrive...`, { toDb: true });
    await Promise.all(uploadPromises);

    // Clean up temporary ASR checkpoint once final tracks are safely uploaded
    if (!existing) await deleteSubtitleCheckpointOnOneDrive(driveId, streamFolderId);

    const completedMeta = {
      state: 'completed',
      phase: 'done',
      model: TRANSCRIBE_MODEL,
      translateModel: isThai ? '' : TRANSLATE_MODEL,
      sourceLanguage: detectedLangCode || sourceLangMeta?.code || '',
      sourceLanguageLabel: detectedLangName || sourceLangMeta?.label || '',
      completedChunks: totalChunks || 1,
      totalChunks: totalChunks || 1,
      nextChunkIndex: 0,
      completedDurationSec: totalDurationSec || Math.round(audioDurationSec || 0),
      totalDurationSec: totalDurationSec || Math.round(audioDurationSec || 0),
      cuesCount: totalCues || 0,
      hasCheckpoint: false,
      checkpointFile: SUBTITLE_CHECKPOINT_FILE,
      resumedFromChunk: resumedFromChunk || 0,
      issue: null,
      updatedAt: new Date().toISOString(),
    };

    const [saved] = await sql`
      UPDATE videos
      SET subtitle_status = 'ready',
          subtitle_srt = ${thaiSrt},
          subtitle_vtt = ${thaiVtt},
          subtitle_tracks = ${JSON.stringify(tracks)}::jsonb,
          subtitle_model = ${modelSummary || TRANSCRIBE_MODEL},
          subtitle_meta = ${JSON.stringify(completedMeta)}::jsonb,
          source_language = CASE WHEN COALESCE(source_language, '') = '' THEN ${detectedLangCode || ''} ELSE source_language END,
          source_cache = NULL,
          source_cache_expires_at = 0,
          updated_at = NOW()
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}
        AND (${!existing}::boolean OR subtitle_tracks = ${JSON.stringify(existing?.tracks ?? [])}::jsonb)
      RETURNING id;
    `;
    if (!saved) throw Error('Subtitle job or tracks changed during upload');

    await logger.log(
      `🎉 สร้างซับไตเติลสำเร็จ (${tracks.map((t) => t.label).join(' + ')} • รวม ${totalCues || '?'} ประโยค)`,
      { level: 'success', toDb: true }
    );
  } catch (err) {
    console.error('❌ [Audio & Subtitle Worker Error]:', err);
    if (audioOnly) {
      await logger.log(`❌ สกัดไฟล์เสียง audio.mp3 ไม่สำเร็จ: ${err.message}`, { level: 'error', toDb: true });
      try {
        await sql`
          UPDATE videos
          SET audio_status = CASE WHEN audio_status = 'ready' THEN 'ready' ELSE 'failed' END,
              subtitle_job_id = '',
              updated_at = NOW()
          WHERE id = ${vidNum};
        `;
      } catch (_) {}
      void activeDriveId;
      void activeStreamFolderId;
      process.exit(1);
    }
    const errCtx = err?.subtitleContext || {
      phase: currentPhase,
      model: currentPhase === 'translate' ? TRANSLATE_MODEL : TRANSCRIBE_MODEL,
      translateModel: TRANSLATE_MODEL,
      sourceLanguage: sourceLangMeta?.code || '',
      sourceLanguageLabel: sourceLangMeta ? sourceLangMeta.label : 'ตรวจอัตโนมัติ',
      totalChunks: 0,
      completedChunks: 0,
      nextChunkIndex: 1,
      completedDurationSec: 0,
      totalDurationSec: 0,
      cuesCount: 0,
      hasCheckpoint: false,
      resumedFromChunk: 0,
    };
    const { subtitleStatus: finalSubStatus, issue } = classifySubtitleError(err, errCtx);
    const failedMeta = {
      state: finalSubStatus === 'paused_quota' ? 'paused_quota' : 'failed',
      phase: errCtx.phase || currentPhase,
      model: errCtx.model || TRANSCRIBE_MODEL,
      translateModel: errCtx.translateModel || TRANSLATE_MODEL,
      sourceLanguage: errCtx.sourceLanguage || sourceLangMeta?.code || '',
      sourceLanguageLabel: errCtx.sourceLanguageLabel || (sourceLangMeta ? sourceLangMeta.label : 'ตรวจอัตโนมัติ'),
      completedChunks: Number(errCtx.completedChunks) || 0,
      totalChunks: Number(errCtx.totalChunks) || 0,
      nextChunkIndex: Number(errCtx.nextChunkIndex) || (Number(errCtx.completedChunks) || 0) + 1,
      completedDurationSec: Number(errCtx.completedDurationSec) || 0,
      totalDurationSec: Number(errCtx.totalDurationSec) || 0,
      cuesCount: Number(errCtx.cuesCount) || 0,
      hasCheckpoint: Boolean(errCtx.hasCheckpoint && Number(errCtx.completedChunks) > 0),
      checkpointFile: SUBTITLE_CHECKPOINT_FILE,
      resumedFromChunk: Number(errCtx.resumedFromChunk) || 0,
      issue,
      updatedAt: new Date().toISOString(),
    };

    if (finalSubStatus === 'paused_quota') {
      await logger.log(
        `⏸️ [พักรอโควตา] ${issue.title} — ${issue.detail} | 💡 ${issue.recommendedAction}`,
        { level: 'warn', toDb: true }
      );
    } else {
      await logger.log(
        `❌ [${issue.code}] ${issue.title} — ${issue.detail}${issue.recommendedAction ? ` | 💡 ${issue.recommendedAction}` : ''}`,
        { level: 'error', toDb: true }
      );
    }

    try {
      await sql`
        UPDATE videos
        SET audio_status = CASE WHEN audio_status = 'ready' THEN 'ready' ELSE 'failed' END,
            subtitle_status = ${finalSubStatus},
            subtitle_meta = ${JSON.stringify(failedMeta)}::jsonb,
            updated_at = NOW()
        WHERE id = ${vidNum};
      `;
    } catch (_) {}
    void activeDriveId;
    void activeStreamFolderId;
    process.exit(1);
  } finally {
    try {
      if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

main();
