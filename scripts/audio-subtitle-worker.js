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
import { recoverSpeech, readGeneratedTrack, activityProbes, speechGaps } from './recover-speech.mjs';
import { joinJapaneseWords, reconcileRepairs, reviewTracks, splitThaiIndexes } from './subtitle-quality.mjs';
import { targetsFrom, restoreReport, archiveName, checkTiming, cleanGloss, untranslated, protectCoverage, reviewSummary, summarizeIssues } from './subtitle-review.mjs';
import { offlineReview } from './offline-subtitles.mjs';
import { MEANING_VERSION, translationGuide, guidePrompt, dialogueWindow, recordMeaning, repairMeaning, guardNewTranslation } from './subtitle-meaning.mjs';
import {
  checkpointError, checkpointWriter, checkIntervals, identifyAudio, progressOf, signature, translateSaved,
} from './subtitle-progress.mjs';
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
  validCues,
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
      WHERE id = ${vidNum} AND subtitle_job_id = ${process.env.SUBTITLE_JOB_ID} AND subtitle_status = 'processing';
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
    if (putRes.status === 200 || putRes.status === 201) {
      if (end !== fileSize) throw Error('Incomplete upload for ' + fileName);
      return await putRes.json();
    }
    if (putRes.status === 202) offset = end;
    else throw new Error(`Chunk upload failed for ${fileName} (${putRes.status})`);
  }
  throw Error('Missing final upload confirmation for ' + fileName);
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
  { validateText = null, purpose = 'translate', guardRequests = false } = {}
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
        guardRequests ? 1 : 4,
        4000,
        GEMINI_REQUEST_TIMEOUT_MS,
        { retryOnTimeout: false, rateLimitDelayMs: 8000 }
      );
    } catch (reqErr) {
      clearInterval(heartbeatTimer);
      if (guardRequests) throw reqErr;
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
    if (guardRequests && res.status>=500) throw Object.assign(Error('Gemini HTTP '+res.status),{httpStatus:res.status});
    if (res.status === 429 && purpose === 'translate') {
      const retryAfterSec = parseRetryAfterSeconds(res.headers.get('Retry-After'), lastErrorText);
      throw Object.assign(new Error('Gemini HTTP 429'), {
        model: candidateModel, httpStatus: 429, retryAfterSec,
        isDailyQuotaExceeded: isDailyQuotaExceeded({ httpStatus: 429, retryAfterSec, errorText: lastErrorText }),
      });
    }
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
  { chunkInfo = '', logger = null, before = [], after = [], review = false, guardRequests = false, guide, neighbours } = {}
) {
  const items = cuesBatch.map((cue, idx) => ({
    id: idx + 1,
    clip_start_seconds: cue.startMs / 1000,
    ...(review && { clip_end_seconds: cue.endMs / 1000 }),
    ...(neighbours && {context_only:neighbours[idx]}),
    text: cue.text.trim(),
  }));
  const prompt = [
    SUBTITLE_THAI_TRANSLATE_PROMPT,
    guidePrompt(guide,cuesBatch),
    'คงคำอุทาน คำลังเล คำพูดซ้ำ และการแก้คำกลางประโยคไว้ในคำแปลตามต้นฉบับ',
    `ภาษาต้นฉบับ: ${detectedLangName}`,
    customPrompt ? `คำสั่งเพิ่มเติมจากผู้ใช้งาน:\n${customPrompt}` : '',
    'แปลเฉพาะข้อความของแต่ละ id ห้ามเติมเหตุการณ์ บทพูด หรือขยายข้อความที่ไม่สมบูรณ์ ใช้บริบทช่วยเลือกความหมายเท่านั้น ห้ามนำคำจากคิวอื่นมาเติม',
    review && 'ก่อนส่งตรวจความสมบูรณ์และเวลาเริ่ม–จบของทุก id ห้ามแบ่งคำไทยหนึ่งคำข้ามคิว ห้ามเชื่อมคำข้ามช่วงเงียบ ถ้าเป็นเศษคำที่ไม่มีความหมายในตัวเองและแปลไม่ได้ให้ใช้ [ฟังไม่ชัด] รักษาคำตอบสั้นและคำอุทานที่มีความหมาย',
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
      purpose: 'translate', guardRequests,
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

async function loadSubtitleCheckpointFromOneDrive(driveId, streamFolderId, file) {
  try {
    const res = await getGraphFile(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(streamFolderId)}:/${encodeURIComponent(file)}:/content`
    );
    if (!res) return null; // Only a real 404 is safe to treat as missing.
    const checkpoint = await res.json();
    if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) throw Error('Invalid JSON');
    return checkpoint;
  } catch (cause) {
    throw checkpointError('อ่าน Checkpoint ไม่สำเร็จ จึงไม่เขียนทับข้อมูลเดิม',
      cause instanceof SyntaxError || cause.message === 'Invalid JSON' ? 'CHECKPOINT_INCOMPATIBLE' : 'CHECKPOINT_READ', cause);
  }
}

async function assertSubtitleJob(videoId, jobId, status = 'processing') {
  const [active] = await sql`SELECT id FROM videos WHERE id = ${videoId}
    AND subtitle_job_id = ${jobId} AND subtitle_status = ${status}`;
  if (!active) throw Error('Subtitle job changed');
}

async function saveSubtitleCheckpointToOneDrive(driveId, streamFolderId, tempDir, checkpoint, file, jobId) {
  const checkpointPath = path.join(tempDir, file);
  const data = JSON.stringify(checkpoint);
  await fs.promises.writeFile(checkpointPath, data, 'utf8');
  await assertSubtitleJob(checkpoint.videoId, jobId);
  const item = await uploadSmallOrChunkedFile(driveId, streamFolderId, file, checkpointPath, 'application/json; charset=utf-8');
  if (!item?.id || Number(item.size) !== Buffer.byteLength(data)) throw Error('Checkpoint size not confirmed');
}

async function deleteSubtitleCheckpointOnOneDrive(driveId, streamFolderId, file, videoId, jobId) {
  try {
    await assertSubtitleJob(videoId, jobId, 'ready');
    const res = await fetchWithRetry(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(streamFolderId)}:/${encodeURIComponent(file)}`,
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
  { driveId, streamFolderId, vidNum, existing = null, jobId, audioId, run }
) {
  if (!existing?.offline && !GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY');
  if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) throw new Error('Cannot determine audio duration');

  const targets = existing?.targets;
  let file = existing?.offline ? 'subtitle_gaps_' + signature([existing.meaning?'meaning':'offline',existing.tracks,existing.prior]) + '.json' :
    targets ? 'subtitle_gaps_' + signature(['review',existing.tracks,targets]) + '.json' :
    existing ? 'subtitle_gaps_' + (existing.repair ? 'repair_' : '') + signature(existing.tracks) + '.json' : SUBTITLE_CHECKPOINT_FILE;
  // Legacy restored reports used kind/start/end before PostgreSQL reordered
  // those fields. Accept only the exact hash of the same rows and tracks.
  if (existing?.offline && !existing.meaning && run.meta?.checkpointFile && file!==run.meta.checkpointFile &&
      existing.prior.issues.every(r=>Object.keys(r).length===3 && 'kind' in r && 'startMs' in r && 'endMs' in r)) {
    const issues=existing.prior.issues.map(({kind,startMs,endMs})=>({kind,startMs,endMs}));
    const legacy='subtitle_gaps_'+signature(['offline',existing.tracks,{...existing.prior,issues}])+'.json';
    if (legacy===run.meta.checkpointFile) file=legacy;
  }
  if (existing && run.meta?.checkpointFile?.startsWith('subtitle_gaps_') && run.meta.checkpointFile !== file) {
    throw checkpointError('แทร็กที่ต้องซ่อมเปลี่ยนไป');
  }
  run.file = file;
  const fresh = !existing && RESUME_MODE === 'fresh';
  const existingCp = fresh ? null : await loadSubtitleCheckpointFromOneDrive(driveId, streamFolderId, file);
  if (!fresh && !existingCp && run.meta?.hasCheckpoint && run.meta.checkpointFile === file) {
    throw checkpointError('ไม่พบไฟล์ที่เคยบันทึกไว้บน OneDrive');
  }
  if (existingCp?.audioId && existingCp.audioId !== audioId) throw checkpointError('ไฟล์เสียงเปลี่ยนไป');
  // Identical MP3 bytes can decode slightly shorter than the first WAV from
  // the raw container. Keep the original time base within the existing tolerance.
  if (existingCp?.audioId && Math.abs(existingCp.audioDurationSec - audioDurationSec) <= 5) {
    audioDurationSec = existingCp.audioDurationSec;
  }
  const langCode = sourceLangMeta?.code || '';
  const langLabel = sourceLangMeta ? sourceLangMeta.label : 'ตรวจอัตโนมัติ';
  let intervals = existingCp?.intervals;
  let activity = existingCp?.activity;
  let localInput;
  if (existing?.offline && !existingCp?.offlinePlan && process.env.SUBTITLE_REVIEW_FILE) {
    localInput=JSON.parse(await fs.promises.readFile(process.env.SUBTITLE_REVIEW_FILE,'utf8'));
    const snapshot=localInput.snapshot;
    if (!intervals && snapshot) {
      if (snapshot.videoId!==vidNum || snapshot.audioId!==audioId || snapshot.sourceLanguage!==langCode ||
          !Number.isFinite(snapshot.audioDurationSec) || Math.abs(snapshot.audioDurationSec-audioDurationSec)>0.1 ||
          localInput.baseline!==signature(existing.tracks) || !localInput.expected)
        throw checkpointError('ข้อมูลช่วงเสียงไม่ตรงกับงานที่ตรวจแล้ว');
      intervals=snapshot.intervals;
      activity=snapshot.activity;
      audioDurationSec=snapshot.audioDurationSec;
    }
  }
  if (!intervals) {
    await logger.log('ตรวจเสียงพูดและเสียงเบาด้วย Silero VAD', { toDb: true });
    const detected = await detectSpeech(seekAudioPath);
    intervals = detected.intervals;
    if (!existingCp) activity = detected.activity;
    if (!intervals.length && !activity?.length) {
      if (existingCp) throw checkpointError('ตรวจไม่พบเสียงในรอบนี้ ข้อมูลเดิมยังอยู่', 'CHECKPOINT_READ');
      throw Error('ไม่พบเสียงพูดในคลิปสำหรับสร้างซับไตเติล');
    }
  }
  if (activity !== undefined && (!Array.isArray(activity) || activity.length)) checkIntervals(activity, audioDurationSec);
  const probeOnly = intervals?.length === 0 && activity?.length > 0;
  if (!probeOnly) checkIntervals(intervals, audioDurationSec);
  const freshRanges = speechChunks(probeOnly ? activity : intervals, audioDurationSec, ASR_CHUNK_SECONDS);
  const resumePlan = resolveAsrCheckpointResume({
    resumeMode: fresh ? 'fresh' : 'resume',
    existingCheckpoint: existingCp, videoId: vidNum, audioId, freshRanges,
    model: TRANSCRIBE_MODEL, chunkSeconds: ASR_CHUNK_SECONDS, sourceLanguage: langCode, audioDurationSec,
  });
  if (resumePlan.preserveExisting) throw checkpointError(resumePlan.reason);
  if (existingCp?.customPrompt != null) {
    if (typeof existingCp.customPrompt !== 'string' || (customPrompt && customPrompt !== existingCp.customPrompt)) {
      throw checkpointError('คำสั่งแปลต่างจากงานเดิม กรุณาใช้คำสั่งเดิมหรือเริ่มใหม่');
    }
    customPrompt = existingCp.customPrompt;
  }

  const ranges = resumePlan.ranges;
  const totalChunks = resumePlan.totalChunks;
  if (!totalChunks) throw new Error('ไม่พบเสียงพูดในคลิปสำหรับสร้างซับไตเติล');

  const checkpoint = resumePlan.checkpoint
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
  const summary = summarizeCheckpoint(checkpoint);
  if (!existing && summary.remainingChunks && (checkpoint.firstPass || checkpoint.recovery || checkpoint.translation)) {
    throw checkpointError('ข้อมูลถอดเสียงไม่ครบสำหรับขั้นตอนที่บันทึกไว้');
  }
  const resumedFromChunk = !existing && resumePlan.checkpoint ? summary.nextChunkIndex : 0;
  if (checkpoint.splits && (Array.isArray(checkpoint.splits) || typeof checkpoint.splits !== 'object' ||
      !Object.values(checkpoint.splits).every(value => value === 'split' || validCues(value)))) {
    throw checkpointError('ข้อมูลช่วงเสียงย่อยไม่ถูกต้อง');
  }
  // Old checkpoints predate the VAD snapshot. Preserve already aligned cues
  // even if a new pass misses speech detected by the original pass.
  checkpoint.legacyAlignment ??= Boolean(existingCp && !existingCp.intervals);
  Object.assign(checkpoint, { audioId, intervals, customPrompt, activity });
  const archiveFile = archiveName(vidNum,audioId,langCode);
  if (targets && !checkpoint.audit) {
    const archive = await loadSubtitleCheckpointFromOneDrive(driveId,streamFolderId,archiveFile);
    if (archive) {
      if (archive.audioId !== audioId || archive.language !== langCode || archive.videoId !== vidNum ||
          !archive.audit?.requests) throw checkpointError('ประวัติตรวจซับไม่ตรงกับเสียงเดิม');
      const { decisions,review,meaning,...saved }=archive.audit;
      checkpoint.audit = { ...saved, decisions:[], history:[...(saved.history||[]),
        {jobId:archive.jobId,decisions,review,meaning,quality:archive.quality}] };
    }
  }
  if (run.previousTracks) {
    const baseline = signature(run.previousTracks);
    if (checkpoint.baseline && checkpoint.baseline !== baseline) throw checkpointError('ซับเปลี่ยนไประหว่างทำงาน');
    checkpoint.baseline = baseline;
  }
  // Legacy checkpoints retain their original recovery plan and translation key.
  const review = Array.isArray(activity);
  const repair = review && (!existing || existing.repair === true);
  if (probeOnly && !existing) {
    ranges.forEach((range,i) => { checkpoint.chunks[i+1] ??= { ...range, cues: [] }; });
  }
  const base = {
    ...(targets && {reviewTargets:targets}),
    ...(existing?.prior && {reviewPrior:existing.prior,offline:!!existing.offline}),
    ...(existing?.meaning && {meaningReview:true}),
    state: 'running', model: TRANSCRIBE_MODEL, translateModel: TRANSLATE_MODEL,
    sourceLanguage: langCode, sourceLanguageLabel: langLabel, resumedFromChunk, checkpointFile: file, issue: null,
  };
  const confirm = async progress => {
    run.meta = { ...base, ...progress, model: progress.phase === 'translate' ? TRANSLATE_MODEL : TRANSCRIBE_MODEL };
    await saveSubtitleMeta(vidNum, run.meta);
  };
  const save = checkpointWriter(checkpoint,
    snapshot => saveSubtitleCheckpointToOneDrive(driveId, streamFolderId, tempDir, snapshot, file, jobId), confirm);
  if (existing?.offline) {
    checkpoint.audit ??= {requests:{},decisions:[]};
    if (!checkpoint.offlinePlan) {
      const input=process.env.SUBTITLE_REVIEW_FILE;
      const {local={},...plan}=localInput ?? {};
      delete plan.snapshot;
      if (!existing.meaning && !input && process.env.SUBTITLE_LOCAL_MODEL) {
        Object.assign(plan,{model:process.env.SUBTITLE_LOCAL_MODEL,baseline:signature(existing.tracks),audioId});
      }
      if (Object.keys(plan).length && (plan.audioId!==audioId || plan.baseline!==signature(existing.tracks)))
        throw checkpointError('แผนตรวจไม่ตรงกับเสียงหรือซับเดิม');
      checkpoint.offlinePlan=plan;
      checkpoint.audit.local={...checkpoint.audit.local,...local};
      await save('recovery');
    }
    const reviewer=existing.meaning ? repairMeaning : offlineReview;
    const result=await reviewer({existing,prior:existing.prior,language:langCode,
      languageCode:sourceLangMeta.bcp47, audioId, file:seekAudioPath, jobId,
      durationMs:Math.round(audioDurationSec*1000),checkpoint,save,model:TRANSCRIBE_MODEL,
      logger,plan:checkpoint.offlinePlan});
    if (checkpoint.offlinePlan.expected && checkpoint.offlinePlan.expected!==signature([result.originalSrt,result.thaiSrt]))
      throw checkpointError('ผลซ่อมต่างจากแผนที่ตรวจไว้');
    checkpoint.audit.detector={videoId:vidNum,audioId,sourceLanguage:langCode,audioDurationSec,intervals,activity};
    run.archive={file:archiveFile,data:{videoId:vidNum,audioId,language:langCode,jobId,
      audit:checkpoint.audit,quality:checkpoint.quality,previous:run.previousTracks}};
    if (existing.meaning) {
      const stats=result.quality.meaning;
      await logger.log('ตรวจความหมาย '+stats.checked+' คิว • แก้ไข '+stats.changed+' คิว • ไม่เรียก API ถอดเสียงหรือแปล',{toDb:true});
    } else await logger.log('ตรวจออฟไลน์ '+result.quality.offline.checked+' รายการ • เพิ่ม '+result.quality.offline.added+
      ' คิว • ไม่เรียก API ถอดเสียงหรือแปล',{toDb:true});
    return {...result,totalChunks,detectedLangName:sourceLangMeta.label};
  }
  if (resumePlan.checkpoint) {
    if (checkpoint.phase==='recovery' && !checkpoint.recovery?.journal &&
        run.meta?.issue?.code==='RECOVERY_ERROR' && /^Transcription status: incomplete/.test(run.meta.issue.detail)) {
      checkpoint.legacyIncompleteAt=checkpoint.recovery?.done;
      await save('recovery');
    }
    await confirm(progressOf(checkpoint));
    await logger.log(`ใช้ Checkpoint เดิม ถอดเสียงแล้ว ${summary.completedChunks}/${totalChunks} ช่วง`, { toDb: true });
  } else if (!fresh) {
    await save('asr');
  }

  const skipChunkIndexes = new Set(
    Object.keys(checkpoint.chunks || {})
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= totalChunks)
  );

  const chunks = existing ? [] : await buildAsrAudioChunks(seekAudioPath, tempDir, audioDurationSec, logger, {
    skipChunkIndexes, ranges,
  });

  let lastTranscribeStartedAt = -Infinity;
  const pacedTranscribeRequest = async (url, ...args) => {
    if (!url.endsWith('/v1beta/interactions')) return fetchWithRetry(url, ...args);
    const waitMs = TRANSCRIBE_INTERVAL_MS - (performance.now() - lastTranscribeStartedAt);
    if (waitMs > 0) {
      await logger.log(`⏳ เว้น ${Math.ceil(waitMs / 1000)} วินาทีตามโควตา ${TRANSCRIBE_MODEL} (150 RPM / 1M TPM)...`, { toDb: true });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastTranscribeStartedAt = performance.now();
    if (targets || checkpoint.phase==='recovery') args[1]=1;
    return fetchWithRetry(url, ...args);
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
        splitState: checkpoint.splits ??= {},
        saveSplit: () => save('asr'),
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
      chunkErr.subtitleContext = {
        ...base, ...run.meta, phase: 'asr', model: chunkErr.model || TRANSCRIBE_MODEL,
        chunkIndex: chunk.index, chunkRange: clockRange,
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
    delete checkpoint.splits;
    await save('asr');
    const summary = summarizeCheckpoint(checkpoint);

    await logger.log(
      `✅ [1/2] ถอดเสียงช่วง ${range} สำเร็จ (${cues.length} ประโยค • ${TRANSCRIBE_MODEL} • คืบหน้า ${summary.completedChunks}/${chunks.length})`,
      { toDb: true }
    );
  }

  const durationMs = Math.round(checkpoint.audioDurationSec * 1000);
  if (!checkpoint.firstPass) {
    const timed = fitGeneratedCueTiming(throttleInterjectionStreaks(flattenCheckpointCues(checkpoint, totalChunks)), durationMs);
    checkpoint.firstPass = existing?.original ?? (checkpoint.legacyAlignment ? timed : alignSpeech(timed, intervals));
  }
  const firstPass = checkpoint.firstPass;
  if (!validCues(firstPass, 0, durationMs)) throw checkpointError('เวลาในซับต้นฉบับไม่ถูกต้อง');
  const probes = review ? activityProbes(activity, intervals, firstPass, durationMs) : [];
  const candidates = await recoverSpeech({
    legacyIncomplete:checkpoint.legacyIncompleteAt!=null && checkpoint.legacyIncompleteAt===checkpoint.recovery?.done,
    repair, probes, targets,
    file: seekAudioPath, intervals, cues: firstPass, durationMs, checkpoint, save,
    languageCode: sourceLangMeta?.bcp47 || '', apiKey: GEMINI_API_KEY, request: pacedTranscribeRequest, logger,
  });
  const { kept, added: recovered, removed } = reconcileRepairs(firstPass, candidates, langCode, repair);
  const merge = (base, additions) => [...base, ...additions].sort((a,b) => a.startMs - b.startMs);
  const verified = merge(kept, recovered);
  // Never change the cue list under a saved translation batch.
  checkpoint.joinWords ??= repair && !checkpoint.translation;
  const { cues: allOriginalCues, pairs } = joinJapaneseWords(verified, checkpoint.joinWords ? langCode : '');
  const qualityOf = async (source, thai, editable) => {
    const previous = !existing && run.previous?.language === dominantLang.code ? run.previous : null;
    const comparison = protectCoverage(previous,source,thai,intervals,durationMs,dominantLang.code);
    const allowed = new Set(editable);
    const timing = checkTiming(source,thai,intervals,durationMs,(c,i) =>
      !existing || allowed.has(thai[i]) || Boolean(targets?.some(q => q.startMs >= c.endMs && q.startMs-c.endMs <= 1000)), activity);
    const unconfirmed = speechGaps(intervals, source, durationMs);
    const windows = probes.concat(unconfirmed).sort((a,b) => a.start-b.start);
    const quality = reviewTracks(source, thai, durationMs, dominantLang.code, windows, allowed);
    if (checkpoint.audit) {
      checkpoint.audit.detector={videoId:vidNum,audioId,sourceLanguage:langCode,audioDurationSec,intervals,activity,firstPass};
      const split=new Set(quality.issues.filter(x=>x.kind==='split').map(x=>x.startMs));
      checkpoint.audit.placeholders=thai.flatMap((c,i)=>c.text.includes('[ฟังไม่ชัด]') ? [{
        cue:i+1,startMs:c.startMs,reason:split.has(c.startMs)?'split':
          checkpoint.languageFixes?.texts?.length && checkpoint.failedGloss?.includes(c.startMs)?'language':
          allowed.has(c)?'translation':'retained',
      }] : []);
    }
    if (checkpoint.recovery?.deferred?.length)
      quality.deferred=checkpoint.recovery.deferred.map(({startMs,endMs,gain})=>({startMs,endMs,gain}));
    const extra = [...comparison.issues,...timing.issues];
    if (!dominantLang.isThai) thai.forEach(({text,startMs,endMs}) => {
      if (untranslated(text)) extra.push({kind:'language',startMs,endMs});
    });
    quality.count += extra.length;
    quality.issues = quality.issues.concat(extra).sort((a,b)=>a.startMs-b.startMs);
    quality.restored = comparison.restored.length;
    quality.retimed = timing.changes.length;
    if (targets) {
      quality.reviewed = reviewSummary(targets,source);
      summarizeIssues(quality,existing.prior ?? quality);
    }
    if (targets && existing.original.some(c => !source.some(s =>
        s.text === c.text && s.startMs === c.startMs && s.endMs >= c.endMs))) {
      throw checkpointError('การตรวจจะทำให้คิวเดิมหาย จึงหยุดก่อนเผยแพร่');
    }
    quality.trackSignature=signature([cuesToSrt(source),cuesToSrt(thai)]);
    if (!dominantLang.isThai) quality.meaning=recordMeaning(checkpoint,source,thai,dominantLang.code);
    checkpoint.quality = { quality, comparison, timing, output:signature([source,thai]) };
    if (checkpoint.audit) {
      const pairs=checkpoint.audit.pairs??={};
      source.forEach((c,i)=>{
        if (!untranslated(thai[i].text) && !/\[(ฟังไม่ชัด|รอตรวจคำแปล)\]/.test(thai[i].text))
          pairs[signature([audioId,langCode,c.startMs,c.endMs,c.text])]=thai[i].text;
      });
    }
    run.archive = { file:archiveFile, data:{ videoId:vidNum,audioId,language:langCode,
      jobId, audit:checkpoint.audit, quality:checkpoint.quality, previous:run.previousTracks || [] } };
    await logger.log(`ตรวจคุณภาพซับ • ตรวจคลื่นเสียงพบ ${probes.length} ช่วง • แทนที่ ${removed.size} คิว • ควรตรวจด้วยตนเอง ${quality.count} จุด`, { toDb: true });
    return { ...quality, replaced: removed.size, joinedWords: pairs.length, activityGroups: probes.length };
  };
  const chunkLangVotes = [];
  const usedTranscribeModel = TRANSCRIBE_MODEL;

  if (!allOriginalCues.length) {
    throw Error('ไม่พบเสียงพูดในคลิปสำหรับสร้างซับไตเติล');
  }

  const dominantLang = sourceLangMeta || resolveLanguageFromTranscript(allOriginalCues, chunkLangVotes, logger);
  await logger.log(
    `🗣️ ภาษาต้นฉบับที่ใช้งาน: ${dominantLang.label} (${dominantLang.code}) • ถอดได้ทั้งหมด ${allOriginalCues.length} ประโยค`,
    { level: 'success', toDb: true }
  );

  if (dominantLang.isThai) {
    const cleanThaiCues = allOriginalCues.map((cue) => existing && !recovered.includes(cue) ? {...cue} : ({
      ...cue,
      text: localizeThaiSpeakerTags(cue.text),
    }));
    const quality = await qualityOf(cleanThaiCues, cleanThaiCues, []);
    const thaiOriginalSrt = cuesToSrt(cleanThaiCues);
    if (checkpoint.phase !== 'upload') await save('upload');
    await logger.log(
      `🇹🇭 เสียงพูดภาษาไทยล้วน (${cleanThaiCues.length} ประโยค) -> จบที่ 1 แทร็กภาษาไทยต้นฉบับ`,
      { level: 'success', toDb: true }
    );
    return {
      isThai: true,
      quality,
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
  const displayOriginalCues = allOriginalCues.map((cue) => existing && !recovered.includes(cue) ? {...cue} : ({
    ...cue,
    text: stripSpeakerTags(cue.text) || cue.text,
  }));

  const retranslate = existing?.repair ? splitThaiIndexes(firstPass, existing.thai, langCode) : new Set();
  const unchanged = new Map();
  if (existing) firstPass.forEach((cue,i) => {
    const old = existing.thai[i];
    const text = targets ? cleanGloss(old.text) : old.text;
    if (!retranslate.has(i) && !(targets && untranslated(text))) unchanged.set(cue,{...old,text});
  });
  if (targets && !checkpoint.translation) {
    checkpoint.reusedThai ??= {};
    for (const c of recovered) {
      const key=signature([audioId,langCode,c.startMs,c.endMs,c.text]);
      const text=checkpoint.audit.pairs?.[key];
      if (text && !untranslated(text)) checkpoint.reusedThai[key]=text;
    }
  }
  if (targets && checkpoint.reusedThai) for (const c of recovered) {
    const text=checkpoint.reusedThai[signature([audioId,langCode,c.startMs,c.endMs,c.text])];
    if (text) unchanged.set(c,{...c,text});
  }
  const retainedThai = allOriginalCues.filter(c => unchanged.has(c)).map(c => unchanged.get(c));
  const pending = allOriginalCues.filter(c => !unchanged.has(c));
  // Never change the prompt key of a partially translated checkpoint.
  if (!checkpoint.translation && !checkpoint.meaningVersion) {
    checkpoint.meaningVersion=MEANING_VERSION;
    checkpoint.guide=translationGuide(allOriginalCues,dominantLang.code);
  }
  const translated = await translateSaved({
    checkpoint, pending, context: allOriginalCues, model: TRANSLATE_MODEL, language: dominantLang.code, guardRequests:Boolean(targets),
    prompt: [SUBTITLE_THAI_TRANSLATE_PROMPT, customPrompt, ...(review ? ['timed-review-v1'] : []),
      ...(checkpoint.meaningVersion ? [checkpoint.meaningVersion,checkpoint.guide] : [])], concurrency: TRANSLATE_CONCURRENCY, save, logger,
    translate: (batch, chunkInfo) => {
      const first = allOriginalCues.indexOf(batch[0]);
      const after = allOriginalCues.indexOf(batch.at(-1)) + 1;
      const neighbours=checkpoint.guide && after-first!==batch.length ? batch.map(c=>{
        const i=allOriginalCues.indexOf(c);
        if(checkpoint.guide.spoken) return [dialogueWindow(allOriginalCues,i,-1),dialogueWindow(allOriginalCues,i,1)];
        return [allOriginalCues[i-1]?.text,allOriginalCues[i+1]?.text];
      }) : null;
      return translateCuesToThaiWithGemini(batch, dominantLang.shortLabel || dominantLang.englishName,
        TRANSLATE_MODEL, customPrompt, {
          chunkInfo, logger, review, guardRequests:Boolean(targets), guide:checkpoint.guide, neighbours,
          before: checkpoint.guide?.spoken ? dialogueWindow(allOriginalCues,first,-1) : allOriginalCues.slice(Math.max(0, first - 2), first).map(c => c.text),
          after: checkpoint.guide?.spoken ? dialogueWindow(allOriginalCues,after-1,1) : allOriginalCues.slice(after, after + 2).map(c => c.text),
        });
    },
  });
  const allThaiCues = merge(retainedThai, translated);
  const missing = [];
  allThaiCues.forEach((c,i) => {
    if (!unchanged.has(allOriginalCues[i])) {
      c.text = cleanGloss(c.text);
      if (untranslated(c.text)) missing.push(i);
    }
  });
  if (missing.length) {
    const fixes = checkpoint.languageFixes ??= {};
    const corrected = await translateSaved({
      checkpoint:fixes, pending:missing.map(i=>allOriginalCues[i]), context:allOriginalCues,guardRequests:Boolean(targets),
      model:TRANSLATE_MODEL, language:dominantLang.code, prompt:['thai-only-v1',customPrompt],
      concurrency:1, save:()=>save('translate'), logger,
      translate:(batch,chunkInfo)=>translateCuesToThaiWithGemini(batch,dominantLang.shortLabel || dominantLang.englishName,
        TRANSLATE_MODEL,customPrompt + '\nตรวจเฉพาะคิวที่ยังมีภาษาอื่นปน แปลเป็นไทยล้วน ใช้อักษรไทยสำหรับคำทับศัพท์',
        {chunkInfo,logger,review:true,guardRequests:Boolean(targets)}),
    });
    corrected.forEach((cue,k) => {
      const i = missing[k], text = cleanGloss(cue.text);
      if (untranslated(text)) (checkpoint.failedGloss??=[]).push(allThaiCues[i].startMs);
      allThaiCues[i].text = !untranslated(text) ? text :
        (existing?.thai[firstPass.indexOf(allOriginalCues[i])]?.text || '[ฟังไม่ชัด]');
    });
  }
  if (checkpoint.meaningVersion) allThaiCues.forEach((c,i)=>{
    const cue=allOriginalCues[i];
    if (unchanged.has(cue)) return;
    const safe=guardNewTranslation(cue,c,dominantLang.code,existing?.thai[firstPass.indexOf(cue)]);
    if (safe!==c.text) {
      (checkpoint.audit.withheld??={})[cue.startMs]=c.text;
      c.text=safe;
    }
  });
  const quality = await qualityOf(displayOriginalCues, allThaiCues, translated);
  const mergedOriginalSrt = cuesToSrt(displayOriginalCues);
  if (checkpoint.phase !== 'upload') await save('upload');

  return {
    isThai: false,
    quality,
    detectedLangCode: dominantLang.code,
    detectedLangName: dominantLang.shortLabel || dominantLang.englishName,
    originalSrt: mergedOriginalSrt,
    thaiSrt: cuesToSrt(allThaiCues),
    totalCues: displayOriginalCues.length,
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
      RETURNING id, subtitle_meta, subtitle_tracks, title, raw_file_name, onedrive_folder_id, master_playlist_path,
        COALESCE(source_language, '') AS source_language
    `
    : await sql`
      UPDATE videos
      SET subtitle_status = 'processing', updated_at = NOW()
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId}
        AND subtitle_status = 'extracting' AND audio_status IN ('extracting', 'ready')
      RETURNING id, subtitle_meta, subtitle_tracks, title, raw_file_name, onedrive_folder_id, master_playlist_path,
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

  const run = { meta: video.subtitle_meta?.hasCheckpoint ? video.subtitle_meta : null };
  const meaning = process.env.RESUME_MODE === 'review-meaning' ||
    (RESUME_MODE !== 'fresh' && Boolean(video.subtitle_meta?.meaningReview));
  const offline = meaning || process.env.RESUME_MODE === 'review-local' ||
    (RESUME_MODE !== 'fresh' && Boolean(video.subtitle_meta?.offline));
  const targeted = offline || process.env.RESUME_MODE === 'review' ||
    (RESUME_MODE !== 'fresh' && Boolean(video.subtitle_meta?.reviewTargets));
  let currentPhase = 'audio';

  try {
    if (targeted && !audioOnly) {
      let reviewPrior=video.subtitle_meta?.reviewPrior ?? video.subtitle_meta?.quality;
      if (offline && reviewPrior?.count>reviewPrior?.issues?.length && process.env.SUBTITLE_REVIEW_FILE) {
        const {restoredIssues}=JSON.parse(await fs.promises.readFile(process.env.SUBTITLE_REVIEW_FILE,'utf8'));
        reviewPrior=restoreReport(reviewPrior,restoredIssues);
      }
      const reviewTargets=targetsFrom({...video.subtitle_meta,quality:reviewPrior});
      if ((!meaning && !reviewTargets.length && !(offline && reviewPrior?.issues?.some(q=>['speed','fragment'].includes(q.kind)))) ||
          (run.meta?.hasCheckpoint && Boolean(run.meta.meaningReview)!==meaning) ||
          (run.meta && !run.meta.reviewTargets)) throw checkpointError('ไม่มีจุดให้ซ่อมหรือมีงานอื่นค้างอยู่');
      run.meta = { ...run.meta, reviewTargets,reviewPrior,offline,meaningReview:meaning };
    }
    if (audioOnly) {
      await logger.log(`🎵 เริ่มงานสกัดไฟล์เสียง audio.mp3 อย่างเดียว (วิดีโอ #${vidNum} • ไม่บูตเสียงและไม่ส่งให้ AI)...`, { toDb: true });
    } else {
      const primaryModel = offline ? 'ออฟไลน์ · 0 คำขอ API' : sourceLangMeta?.isThai
        ? TRANSCRIBE_MODEL
        : `${TRANSCRIBE_MODEL} + ${TRANSLATE_MODEL}`;
      const langBanner = sourceLangMeta ? ` • ภาษาตั้งต้น: ${sourceLangMeta.label}` : ' • ภาษา: ตรวจอัตโนมัติ';
      const modeBanner = RESUME_MODE === 'fresh' ? ' • โหมดเริ่มใหม่' : '';
      await logger.log(`🎬 เริ่มงานสกัดเสียงและสร้างซับไตเติล (วิดีโอ #${vidNum}, โมเดล ${primaryModel}${langBanner}${modeBanner})...`, { toDb: true });

      await saveSubtitleMeta(vidNum, {
        ...run.meta, state: 'running', phase: 'audio', issue: null,
        model: TRANSCRIBE_MODEL, translateModel: TRANSLATE_MODEL,
        sourceLanguage: sourceLangMeta?.code || '', hasCheckpoint: Boolean(run.meta?.hasCheckpoint),
      });
    }

    await logger.log('🔑 กำลังยืนยันตัวตนกับ Microsoft OneDrive...', { toDb: false });
    const driveId = await getUserDriveId();
    const streamFolderId = offline ? video.onedrive_folder_id : await ensureStreamFolder(driveId, vidNum);
    if (!streamFolderId) throw checkpointError('ไม่พบโฟลเดอร์เสียง');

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
    if (offline && !reuseAudio) throw checkpointError('ซ่อมออฟไลน์ต้องใช้ไฟล์เสียงเดิม');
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
      WHERE id = ${vidNum} AND subtitle_job_id = ${jobId};
    `;
    if (audioOnly) {
      await logger.log(`✅ audio.mp3 (${audioMB} MB) พร้อมใช้งานแล้ว (ข้ามการบูตเสียงและไม่ส่งถอดซับ AI)`, { level: 'success', toDb: true });
      return;
    }
    await logger.log(`✅ audio.mp3 (${audioMB} MB) พร้อมถอดซับ`, { level: 'success', toDb: true });

    // 3. Generate or resume subtitles using the cached audio identity.
    currentPhase = 'asr';
    let existing = null;
    run.previousTracks = video.subtitle_tracks;
    if (targeted || ['gaps','repair'].includes(process.env.RESUME_MODE) ||
        (RESUME_MODE !== 'fresh' && run.meta?.checkpointFile?.startsWith('subtitle_gaps_'))) {
      const [row] = await sql`SELECT subtitle_tracks FROM videos WHERE id = ${vidNum}`;
      const tracks = row.subtitle_tracks;
      const original = tracks?.find(t => t.lang === sourceLangMeta?.code &&
        (t.isOriginal || t.id === 'original' || sourceLangMeta.isThai));
      const thai = tracks?.find(t => t.lang === 'th');
      if (!original || !thai || tracks.length !== (sourceLangMeta.isThai ? 1 : 2)) {
        throw Error('Expected generated original and Thai tracks only');
      }
      existing = { original: readGeneratedTrack(original.srt), thai: readGeneratedTrack(thai.srt), tracks };
      if (targeted) {
        existing.targets = run.meta.reviewTargets;
        existing.prior = run.meta.reviewPrior;
        existing.offline=offline;
        existing.meaning=meaning;
        if (meaning && (sourceLangMeta.isThai || original.id!=='original' || thai.id!=='th' ||
            original.isOriginal===false || thai.isAutoTranslate===false || !existing.prior?.trackSignature))
          throw checkpointError('ต้องมีแทร็กต้นฉบับและคำแปลที่มีประวัติตรวจ');
        if (offline && !meaning && (!original.isOriginal || (!sourceLangMeta.isThai && !thai.isAutoTranslate &&
            !(thai.id==='th' && thai.isAutoTranslate===undefined && existing.prior?.trackSignature &&
              (process.env.SUBTITLE_REVIEW_FILE || video.subtitle_meta?.offline)))))
          throw checkpointError('ซ่อมออฟไลน์ได้เฉพาะแทร็กอัตโนมัติ');
      }
      existing.repair = process.env.RESUME_MODE === 'repair' ||
        run.meta?.checkpointFile?.startsWith('subtitle_gaps_repair_');
      if (existing.original.length !== existing.thai.length || existing.original.some((c,i) =>
        c.startMs !== existing.thai[i].startMs || c.endMs !== existing.thai[i].endMs)) {
        throw Error('Subtitle timings differ');
      }
    } else if (video.subtitle_tracks?.length) {
      const original = video.subtitle_tracks.find(t=>t.isOriginal);
      const thai = video.subtitle_tracks.find(t=>t.lang==='th');
      if (original && thai && (thai.isAutoTranslate || original===thai)) {
        try {
          const a = readGeneratedTrack(original.srt), b = readGeneratedTrack(thai.srt);
          if (a.length===b.length && a.every((c,i) => c.startMs===b[i].startMs && c.endMs===b[i].endMs &&
              (!i || c.startMs>=a[i-1].endMs))) run.previous = {original:a,thai:b,language:original.lang};
        } catch {
          await logger.log('สำรองแทร็กเดิมที่ไม่ได้อยู่ในรูปแบบซับอัตโนมัติ', {toDb:true});
        }
      }
    }
    const subResult = await generateSubtitlesWithGemini(
      seekAudioPath,
      sourceLangMeta,
      CUSTOM_PROMPT,
      tempDir,
      audioDurationSec,
      logger,
      { driveId, streamFolderId, vidNum, existing, jobId, run, audioId: await identifyAudio(localAudioPath) }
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

    await assertSubtitleJob(vidNum, jobId);
    if (run.archive) {
      const [current] = await sql`SELECT subtitle_tracks FROM videos WHERE id=${vidNum} AND subtitle_job_id=${jobId}`;
      if (signature(current?.subtitle_tracks ?? null)!==signature(run.previousTracks ?? null)) throw Error('Subtitle tracks changed before publication');
      await saveSubtitleCheckpointToOneDrive(driveId,streamFolderId,tempDir,run.archive.data,run.archive.file,jobId);
    }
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

    const completedMeta = {
      quality: subResult.quality,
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
        AND subtitle_status = 'processing' AND subtitle_tracks IS NOT DISTINCT FROM ${run.previousTracks == null ? null : JSON.stringify(run.previousTracks)}::jsonb
      RETURNING id;
    `;
    if (!saved) throw Error('Subtitle job or tracks changed during upload');
    await deleteSubtitleCheckpointOnOneDrive(driveId, streamFolderId, run.file, vidNum, jobId);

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
          WHERE id = ${vidNum} AND subtitle_job_id = ${jobId};
        `;
      } catch (_) {}
      process.exit(1);
    }
    const errCtx = {
      phase: currentPhase, sourceLanguage: sourceLangMeta?.code || '',
      sourceLanguageLabel: sourceLangMeta?.label || 'ตรวจอัตโนมัติ',
      ...run.meta, ...err?.subtitleContext,
    };
    if (currentPhase === 'audio') errCtx.phase = 'audio';
    if (errCtx.phase === 'translate') errCtx.model = TRANSLATE_MODEL;
    const { subtitleStatus: finalSubStatus, issue } = classifySubtitleError(err, errCtx);
    const failedMeta = {
      ...errCtx,
      state: finalSubStatus === 'paused_quota' ? 'paused_quota' : 'failed',
      model: errCtx.model || TRANSCRIBE_MODEL,
      translateModel: TRANSLATE_MODEL,
      hasCheckpoint: Boolean(run.meta?.hasCheckpoint),
      checkpointFile: run.file || run.meta?.checkpointFile || SUBTITLE_CHECKPOINT_FILE,
      issue, updatedAt: new Date().toISOString(),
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
        WHERE id = ${vidNum} AND subtitle_job_id = ${jobId} AND subtitle_status = 'processing';
      `;
    } catch (_) {}
    process.exit(1);
  } finally {
    try {
      if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

main();
