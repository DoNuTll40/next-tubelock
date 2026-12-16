/**
 * TubeLock Progressive Cloud Transcoder Worker (5x Parallel Lanes + Dedicated 4K + Sharpness Tuned)
 * Optimized for GitHub Actions Public Repo Runner (5x 4 vCPU / 16GB RAM / Freed NVMe + RAM Disk)
 *
 * Parallel Multi-Lane Architecture (100% Output & API Compatible):
 * - Lane 1 (`fast_sd`):  poster.jpg + Pass 1 (144p + Storyboard SD/HD -> instant READY) + SD renditions (240p/360p/480p for <=720p, 360p+480p for >=1080p) + Hi-Res FLAC
 * - Lane 2 (`hd`):       Pass 4 (720p HD, priority shards)
 * - Lane 3 (`fhd`):      Pass 5 (1080p Full HD, queued shards)
 * - Lane 4 (`qhd`):      Pass 6 (1440p 2K dedicated — skips download via remote ffprobe if < 1440p)
 * - Lane 5 (`uhd`):      Pass 7 (2160p 4K dedicated — full 4 Cores / 16GB RAM, skips download if < 2160p)
 * - Finalize (`finalize`): Authoritative master.m3u8 sync + /raw/ cleanup (when AI workers idle) + 100% READY
 * - Legacy (`all`):      Runs all 5 lanes + finalize sequentially in one process (local CLI fallback)
 */

import { videoPlan, planExtras } from './video-plan.mjs';
import { downloadCopySource, openRangeSource } from './range-source.mjs';
import { copyTier, copyHlsArgs, checkCopyPlaylist } from './copy-hls.mjs';
import { sdSliceArgs, stageSdSlice } from './sd-slices.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import { neon } from '@neondatabase/serverless';
import {
    getRenditionBitratePlan,
    getRenditionDimensions,
    getSdEncodeProfile,
    getSdRenditionTiers,
    getSourceResolutionLabel,
    supportsRendition,
} from '../src/lib/transcodeResolution.mjs';
import { computePreviewDimensions, computePreviewReelPlan, PREVIEW_FILE_NAME, PREVIEW_FPS } from '../src/lib/previewReel.mjs';
import {
    computeLaneShardPlan,
    getShardInitFileName,
    getShardManifestFileName,
    getShardSegmentPrefix,
    mergeHlsShardManifests,
    parseHlsShardManifest,
} from '../src/lib/uhdShards.mjs';
import { buildDolbyVisionHlsArgs, formatHevcCodec, getDolbyVisionSource, readHevcConfiguration, validateDolbyVisionHls } from './dolby-vision.mjs';
import {
    ensureWorkerLogsColumn,
    createWorkerLogger,
    downloadFileWithProgress,
    downloadRawSourceFromOneDrive,
    formatDurationShort,
    locateRawSourceOnOneDrive,
} from './worker-utils.js';

// 1. Environment & Inputs
const VIDEO_ID = process.env.VIDEO_ID || process.argv[2];
const RAW_FILE_NAME = process.env.RAW_FILE_NAME || process.argv[3];
const VIDEO_TITLE = process.env.VIDEO_TITLE || process.argv[4] || 'Untitled Video';
const VERSION_ID = (process.env.VERSION_ID || '').trim();

const LANE_TIERS = { fast_sd: 144, hd: 720, fhd: 1080, qhd: 1440, uhd: 2160 };
const SHARDED_LANES = {
    fast_sd: { number: 1, shortRes: 'SD', title: 'SD + Storyboard' },
    hd: { number: 2, shortRes: '720p', title: '720p HD' },
    fhd: { number: 3, shortRes: '1080p', title: '1080p FHD' },
    qhd: { number: 4, shortRes: '2K', title: '1440p 2K' },
    uhd: { number: 5, shortRes: '4K', title: '2160p 4K' },
};
const VALID_LANES = new Set([
    'all', 'sd_extras', 'finalize',
    ...Object.keys(SHARDED_LANES).flatMap((lane) => [lane, `plan_${lane}`, `merge_${lane}`]),
]);
const RAW_LANE = (process.env.TRANSCODE_LANE || 'all').trim().toLowerCase();
const TRANSCODE_LANE = VALID_LANES.has(RAW_LANE) ? RAW_LANE : 'all';
const IS_PARALLEL_LANE = TRANSCODE_LANE !== 'all' && TRANSCODE_LANE !== 'finalize';
const TRANSCODE_RUN_ID = (
    process.env.TRANSCODE_RUN_ID ||
    process.env.GITHUB_RUN_ID ||
    `local_${Date.now()}`
).trim();
const ONLY_LANE = (process.env.ONLY_LANE || '').trim().toLowerCase();
const MERGE_EXISTING_QUALITIES =
    String(process.env.MERGE_EXISTING_QUALITIES || '').trim().toLowerCase() === 'true' ||
    Boolean(ONLY_LANE);

// Optional 720p/1080p/2K/4K coordinates from the GitHub Actions matrix.
const RAW_SHARD_INDEX = process.env.SHARD_INDEX ?? process.env.UHD_SHARD_INDEX;
const RAW_SHARD_COUNT = process.env.SHARD_COUNT ?? process.env.UHD_SHARD_COUNT;
const RAW_SHARD_START = process.env.SHARD_START ?? process.env.UHD_SHARD_START;
const RAW_SHARD_END = process.env.SHARD_END ?? process.env.UHD_SHARD_END;
const SHARD_INDEX =
    RAW_SHARD_INDEX !== undefined && RAW_SHARD_INDEX !== ''
        ? Math.max(0, Number(RAW_SHARD_INDEX) || 0)
        : 0;
const SHARD_COUNT =
    RAW_SHARD_COUNT !== undefined && RAW_SHARD_COUNT !== ''
        ? Math.max(1, Number(RAW_SHARD_COUNT) || 1)
        : 1;
const SHARD_START =
    RAW_SHARD_START !== undefined && RAW_SHARD_START !== ''
        ? Math.max(0, Number(RAW_SHARD_START) || 0)
        : 0;
const SHARD_END =
    RAW_SHARD_END !== undefined && RAW_SHARD_END !== ''
        ? Number(RAW_SHARD_END)
        : null;
const SD_GROUP = process.env.SD_GROUP;
const ACTIVE_SHARD =
    Object.hasOwn(SHARDED_LANES, TRANSCODE_LANE) && (SHARD_COUNT > 1 || (TRANSCODE_LANE === 'fast_sd' && SD_GROUP))
        ? {
            index: SHARD_INDEX,
            count: SHARD_COUNT,
            label: `${SHARD_INDEX + 1}/${SHARD_COUNT}`,
            startSec: SHARD_START,
            endSec: Number.isFinite(SHARD_END) && SHARD_END > SHARD_START ? SHARD_END : null,
        }
        : null;

// จำกัดการอัปโหลดต่อเครื่องเพื่อป้องกัน Microsoft Graph 429
const UPLOAD_CONCURRENCY = ACTIVE_SHARD ? 2 : IS_PARALLEL_LANE ? 3 : 8;

const LANE_DISPLAY_LABELS = {
    sd_extras: 'Hi-Res / Dolby',
    finalize: 'HLS Finalize',
    all: 'HLS Engine',
};
for (const [lane, { number, shortRes, title }] of Object.entries(SHARDED_LANES)) {
    const label = ACTIVE_SHARD && TRANSCODE_LANE === lane ? `${shortRes} Shard ${ACTIVE_SHARD.label}` : title;
    LANE_DISPLAY_LABELS[lane] = `HLS Lane ${number} (${label})`;
    LANE_DISPLAY_LABELS[`plan_${lane}`] = `HLS ${shortRes} Planner`;
    LANE_DISPLAY_LABELS[`merge_${lane}`] = `HLS ${shortRes} Merger`;
}

const DATABASE_URL = process.env.DATABASE_URL || '';
const AZURE_TENANT_ID = (process.env.AZURE_TENANT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_ID = (process.env.AZURE_CLIENT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_SECRET = (process.env.AZURE_CLIENT_SECRET || '').replace(/['"]/g, '').trim();
let ONEDRIVE_USER_ID = (process.env.ONEDRIVE_USER_ID || '').replace(/['"]/g, '').trim();
ONEDRIVE_USER_ID = ONEDRIVE_USER_ID.replace('@donuttll40.', '@donutll40.');

if (!VIDEO_ID || (!RAW_FILE_NAME && TRANSCODE_LANE !== 'finalize' && !TRANSCODE_LANE.startsWith('merge_'))) {
    console.error('❌ Missing required parameters: VIDEO_ID and RAW_FILE_NAME must be provided.');
    process.exit(1);
}

const vidNum = Number(VIDEO_ID);
if (!Number.isFinite(vidNum) || vidNum <= 0) {
    console.error(`❌ Invalid VIDEO_ID: "${VIDEO_ID}". Expected a positive integer.`);
    process.exit(1);
}

let versionNum = null;
if (VERSION_ID) {
    versionNum = Number(VERSION_ID);
    if (!Number.isFinite(versionNum) || versionNum <= 0) {
        console.error(`❌ Invalid VERSION_ID: "${VERSION_ID}". Expected a positive integer.`);
        process.exit(1);
    }
}

if (!DATABASE_URL || !AZURE_TENANT_ID || !AZURE_CLIENT_ID || !AZURE_CLIENT_SECRET || !ONEDRIVE_USER_ID) {
    console.error('❌ Missing required environment secrets. Check GitHub Actions secrets configuration.');
    process.exit(1);
}

// 2. Initialize Database Client
const dbUrl = (DATABASE_URL || '').trim();
const sql = neon(dbUrl);
const logger = createWorkerLogger(sql, vidNum, 'hls', LANE_DISPLAY_LABELS[TRANSCODE_LANE] || 'HLS Engine', {
    versionId: versionNum,
});
let schemaChecked = false;

function getRunnerSpecs() {
    try {
        const cpus = os.cpus() || [];
        const cpuModel = cpus[0]?.model?.trim() || 'GitHub Actions Runner CPU';
        const cpuCores = cpus.length || 1;
        const totalRamGb = (os.totalmem() / (1024 ** 3)).toFixed(1);
        const freeRamGb = (os.freemem() / (1024 ** 3)).toFixed(1);

        let osName = `${os.type()} ${os.release()}`;
        try {
            if (fs.existsSync('/etc/os-release')) {
                const osRel = fs.readFileSync('/etc/os-release', 'utf8');
                const prettyMatch = osRel.match(/PRETTY_NAME="([^"]+)"/);
                if (prettyMatch) osName = prettyMatch[1];
            }
        } catch (_) { }

        let diskSpace = 'N/A';
        try {
            if (fs.statfsSync) {
                const stats = fs.statfsSync('.');
                const freeGb = ((stats.bavail * stats.bsize) / (1024 ** 3)).toFixed(1);
                const totalGb = ((stats.blocks * stats.bsize) / (1024 ** 3)).toFixed(1);
                diskSpace = `${freeGb} GB / ${totalGb} GB`;
            }
        } catch (_) { }

        return {
            cpuModel,
            cpuCores,
            totalRamGb: `${totalRamGb} GB`,
            freeRamGb: `${freeRamGb} GB`,
            osName,
            arch: os.arch(),
            diskSpace,
            hostname: os.hostname(),
            nodeVersion: process.version,
            parallelLanes: IS_PARALLEL_LANE ? 5 : 1,
        };
    } catch {
        return {
            cpuModel: 'Virtual CPU',
            cpuCores: os.cpus()?.length || 4,
            totalRamGb: '16.0 GB',
            freeRamGb: 'N/A',
            osName: 'Linux Ubuntu',
            arch: 'x64',
            diskSpace: 'N/A',
            hostname: 'gh-runner',
            nodeVersion: process.version,
            parallelLanes: IS_PARALLEL_LANE ? 5 : 1,
        };
    }
}

// เลือกใช้ RAM Disk (/dev/shm) เฉพาะเมื่อขนาดไฟล์และผลลัพธ์จะไม่ล้น 12GB แน่นอน
// นอกนั้นใช้ NVMe SSD ของ Runner ที่เคลียร์พื้นที่ไว้แล้ว (~50GB+) เพื่อป้องกัน ENOSPC สำหรับคลิปยาว/ไฟล์ใหญ่
function selectOptimalWorkDir(workKey, requiredBytes = 0, lane = 'all') {
    const shmPath = '/dev/shm';
    try {
        if (process.platform === 'linux' && fs.existsSync(shmPath) && fs.statfsSync) {
            const stats = fs.statfsSync(shmPath);
            const freeBytes = stats.bavail * stats.bsize;
            const maxRawForShm =
                lane === 'fast_sd'
                    ? 4.0 * 1024 ** 3
                    : (lane === 'qhd' || lane === 'uhd')
                        ? 1.5 * 1024 ** 3
                        : 2.5 * 1024 ** 3;
            const safetyMultiplier =
                lane === 'fast_sd'
                    ? 2.5
                    : (lane === 'qhd' || lane === 'uhd')
                        ? 4.0
                        : 3.0;
            if (
                requiredBytes <= maxRawForShm &&
                freeBytes > Math.max(requiredBytes * safetyMultiplier, 2.5 * 1024 ** 3)
            ) {
                console.log(
                    `🚀 [RAM Disk Enabled] Using /dev/shm (${(freeBytes / (1024 ** 3)).toFixed(1)} GB free) for lane=${lane}`
                );
                return path.join(shmPath, 'tubelock_transcode', `${workKey}_${lane}`);
            }
        }
    } catch (_) { }
    return path.resolve('./temp_transcode', `${workKey}_${lane}`);
}

// Concurrency Pool Helper สำหรับอัปโหลดไฟล์ขนานกัน
async function runWithConcurrency(items, concurrency, taskFn) {
    const results = [];
    const executing = new Set();
    for (const item of items) {
        const p = Promise.resolve().then(() => taskFn(item));
        results.push(p);
        executing.add(p);
        const clean = () => executing.delete(p);
        p.then(clean, clean);
        if (executing.size >= concurrency) {
            await Promise.race(executing);
        }
    }
    return Promise.all(results);
}

async function ensureDbSchemaOnce() {
    if (schemaChecked) return;
    schemaChecked = true;
    const alters = [
        () => sql`ALTER TABLE videos ALTER COLUMN fps TYPE NUMERIC(7, 3);`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS bitrate INTEGER;`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS runner_specs JSONB;`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS m3u8_cache_br TEXT;`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS ready_qualities JSONB DEFAULT '[]'::jsonb;`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS lane_progress JSONB DEFAULT '{}'::jsonb;`,
        () => sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS audio_channels INTEGER;`,
        () => sql`ALTER TABLE video_versions ADD COLUMN IF NOT EXISTS m3u8_cache_br TEXT;`,
        () => sql`ALTER TABLE video_versions ADD COLUMN IF NOT EXISTS ready_qualities JSONB DEFAULT '[]'::jsonb;`,
        () => sql`ALTER TABLE video_versions ADD COLUMN IF NOT EXISTS lane_progress JSONB DEFAULT '{}'::jsonb;`,
        () => sql`ALTER TABLE video_versions ADD COLUMN IF NOT EXISTS audio_channels INTEGER;`,
    ];
    for (const fn of alters) {
        try { await fn(); } catch (_) { }
    }
    await ensureWorkerLogsColumn(sql);
}

// Network Resilience: รองรับ Retry เมื่อเจอ Rate Limit (429), Lock (423) หรือ Timeout (503/504)
async function fetchWithRetry(url, options = {}, retries = 6, delay = 2000) {
    for (let i = 0; i < retries; i++) {
        try {
            const res = await fetch(url, {
                ...options,
                signal: AbortSignal.timeout(90000),
            });
            if ((res.status === 423 || res.status === 429 || res.status === 503 || res.status === 504) && i < retries - 1) {
                const retryAfterSec = parseInt(res.headers.get('Retry-After') || '3', 10);
                const waitMs = Math.max(delay, (Number.isFinite(retryAfterSec) ? retryAfterSec : 3) * 1000);
                console.warn(`⏳ [HTTP ${res.status}] Rate limited/locked. Waiting ${(waitMs / 1000).toFixed(1)}s before retry ${i + 1}/${retries}...`);
                await new Promise((r) => setTimeout(r, waitMs));
                delay = Math.min(delay * 1.5, 20000);
                continue;
            }
            return res;
        } catch (err) {
            const isLast = i === retries - 1;
            if (isLast) throw err;
            console.warn(`⚠️ [Network Retry] ${err.message} -> ลองใหม่รอบที่ ${i + 1}/${retries} ในอีก ${(delay / 1000).toFixed(1)} วิ...`);
            await new Promise((r) => setTimeout(r, delay));
            delay = Math.min(delay * 1.5, 20000);
        }
    }
}

function sanitizeExtra(extra = {}) {
    return {
        safeDuration:
            extra.duration != null && Number.isFinite(Number(extra.duration))
                ? Math.max(0, Math.round(Number(extra.duration)))
                : null,
        safeFps:
            extra.fps != null && Number.isFinite(Number(extra.fps)) && Number(extra.fps) > 0
                ? Math.round(Number(extra.fps) * 1000) / 1000
                : null,
        safeBitrate:
            extra.bitrate != null && Number.isFinite(Number(extra.bitrate))
                ? Math.max(0, Math.round(Number(extra.bitrate)))
                : null,
        safeFileSize:
            extra.file_size_bytes != null && Number.isFinite(Number(extra.file_size_bytes))
                ? Math.max(0, Math.round(Number(extra.file_size_bytes)))
                : null,
        safeAudioChannels:
            extra.audio_channels != null && Number.isFinite(Number(extra.audio_channels))
                ? Math.max(0, Math.round(Number(extra.audio_channels)))
                : null,
    };
}

/**
 * Atomic, Monotonic, Race-Free Lane Progress & Metadata Update.
 * - Uses direct column expressions inside UPDATE SET (no CTE reading the same table)
 *   so PostgreSQL row locks serialize concurrent lanes cleanly.
 * - Never downgrades status once 'READY' is reached.
 * - Computes weighted transcode_progress across fast_sd (25%), hd (15%), fhd (15%), qhd (15%), uhd (15%) + base 10% (cap 95%).
 */
async function updateLaneProgress({
    lane = TRANSCODE_LANE,
    lanePct = 0,
    slicePct = null,
    status = 'TRANSCODING',
    stageDetail = '',
    errorMsg = '',
    extra = {},
    invalidateCache = false,
}) {
    await ensureDbSchemaOnce();
    // Keep the most recent reading per shard in the same atomic update.
    // Ticket matching prevents a previous run's samples from leaking into a retry.
    const ticket = process.env.QUEUE_TICKET || process.env.GITHUB_RUN_ID;
    const sample = ticket && slicePct != null ? {
        ticket, percent: Math.max(0, Math.min(99, Math.round(slicePct))), at: Date.now(),
    } : null;
    const clampedPct = Math.max(0, Math.min(100, Math.round(Number(lanePct) || 0)));
    const { safeDuration, safeFps, safeBitrate, safeFileSize, safeAudioChannels } = sanitizeExtra(extra);
    const laneKey = ['fast_sd', 'hd', 'fhd', 'qhd', 'uhd'].includes(lane) ? lane : 'fast_sd';
    const keepExistingRuns = typeof MERGE_EXISTING_QUALITIES !== 'undefined' && MERGE_EXISTING_QUALITIES;

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const targetTag = versionNum ? `Video #${vidNum} (v${versionNum})` : `Video #${vidNum}`;
            let resultRows;

            if (versionNum) {
                resultRows = await sql`
                    UPDATE video_versions
                    SET
                      lane_progress = COALESCE(lane_progress, '{}'::jsonb) ||
                        CASE WHEN ${Boolean(sample)}::boolean THEN jsonb_build_object(
                          'samples', (CASE WHEN lane_progress->>'run_id' = ${TRANSCODE_RUN_ID}
                            THEN COALESCE(lane_progress->'samples', '{}'::jsonb) ELSE '{}'::jsonb END)
                            || jsonb_build_object(${(process.env.SD_GROUP === 'standard' ? 'sd' : laneKey) + '_' + SHARD_INDEX}::text, ${JSON.stringify(sample)}::jsonb)
                        ) ELSE '{}'::jsonb END || jsonb_build_object(
                        'run_id', CAST(${TRANSCODE_RUN_ID} AS TEXT),
                        'lanes',
                        (
                          CASE
                            WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT)
                              THEN COALESCE(lane_progress->'lanes', '{}'::jsonb)
                            WHEN ${keepExistingRuns}::boolean
                              THEN COALESCE(lane_progress->'lanes', '{"fast_sd":100,"hd":100,"fhd":100,"qhd":100}'::jsonb)
                            ELSE '{}'::jsonb
                          END
                        ) || jsonb_build_object(
                          CAST(${laneKey} AS TEXT),
                          GREATEST(
                            CASE
                              WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT)
                                THEN COALESCE((lane_progress->'lanes'->>CAST(${laneKey} AS TEXT))::int, 0)
                              ELSE 0
                            END,
                            CAST(${clampedPct} AS INTEGER)
                          )
                        )
                      ),
                      transcode_progress = CASE
                        WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT) THEN
                          GREATEST(
                            COALESCE(transcode_progress, 0),
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 0) END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'hd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'hd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'fhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'fhd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'qhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'qhd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'uhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'uhd')::int, 0) END) * 0.15
                              )::int
                            )
                          )
                        WHEN ${keepExistingRuns}::boolean THEN
                          GREATEST(
                            LEAST(95, COALESCE(transcode_progress, 70)),
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 100) END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'hd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'fhd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'qhd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'uhd')::int, 0) END) * 0.15
                              )::int
                            )
                          )
                        ELSE
                          GREATEST(
                            10,
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15
                              )::int
                            )
                          )
                      END,
                      status = CASE
                        WHEN status = 'READY' THEN 'READY'
                        ELSE CAST(${status} AS TEXT)
                      END,
                      stage_detail = COALESCE(CAST(${stageDetail || null} AS TEXT), stage_detail),
                      error_message = CASE
                        WHEN CAST(${errorMsg} AS TEXT) <> '' THEN CAST(${errorMsg} AS TEXT)
                        WHEN COALESCE(lane_progress->>'run_id', '') <> CAST(${TRANSCODE_RUN_ID} AS TEXT) THEN ''
                        ELSE error_message
                      END,
                      source_cache_br = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN NULL ELSE source_cache_br END,
                      m3u8_cache_br = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN NULL ELSE m3u8_cache_br END,
                      source_cache_items_count = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN 0 ELSE source_cache_items_count END,
                      source_cache_expires_at = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN 0 ELSE source_cache_expires_at END,
                      thumbnail_url = COALESCE(CAST(${extra.thumbnail_url ?? null} AS TEXT), thumbnail_url),
                      onedrive_folder_id = COALESCE(CAST(${extra.onedrive_folder_id ?? null} AS TEXT), onedrive_folder_id),
                      hls_folder_path = COALESCE(CAST(${extra.hls_folder_path ?? null} AS TEXT), hls_folder_path),
                      master_playlist_path = COALESCE(CAST(${extra.master_playlist_path ?? null} AS TEXT), master_playlist_path),
                      storyboard_vtt_path = COALESCE(CAST(${extra.storyboard_vtt_path ?? null} AS TEXT), storyboard_vtt_path),
                      duration = COALESCE(CAST(${safeDuration} AS INTEGER), duration),
                      resolution = COALESCE(CAST(${extra.resolution ?? null} AS TEXT), resolution),
                      fps = COALESCE(CAST(${safeFps} AS NUMERIC), fps),
                      codec = COALESCE(CAST(${extra.codec ?? null} AS TEXT), codec),
                      bitrate = COALESCE(CAST(${safeBitrate} AS INTEGER), bitrate),
                      audio_channels = COALESCE(CAST(${safeAudioChannels} AS INTEGER), audio_channels),
                      file_size_bytes = COALESCE(CAST(${safeFileSize} AS BIGINT), file_size_bytes),
                      updated_at = NOW()
                    WHERE id = ${versionNum} AND video_id = ${vidNum}
                    RETURNING transcode_progress, status;
                `;
                if (extra.runner_specs) {
                    try {
                        await sql`UPDATE video_versions SET runner_specs = ${JSON.stringify(extra.runner_specs)}::jsonb WHERE id = ${versionNum} AND video_id = ${vidNum};`;
                    } catch (_) { }
                }
            } else {
                resultRows = await sql`
                    UPDATE videos
                    SET
                      lane_progress = COALESCE(lane_progress, '{}'::jsonb) ||
                        CASE WHEN ${Boolean(sample)}::boolean THEN jsonb_build_object(
                          'samples', (CASE WHEN lane_progress->>'run_id' = ${TRANSCODE_RUN_ID}
                            THEN COALESCE(lane_progress->'samples', '{}'::jsonb) ELSE '{}'::jsonb END)
                            || jsonb_build_object(${(process.env.SD_GROUP === 'standard' ? 'sd' : laneKey) + '_' + SHARD_INDEX}::text, ${JSON.stringify(sample)}::jsonb)
                        ) ELSE '{}'::jsonb END || jsonb_build_object(
                        'run_id', CAST(${TRANSCODE_RUN_ID} AS TEXT),
                        'lanes',
                        (
                          CASE
                            WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT)
                              THEN COALESCE(lane_progress->'lanes', '{}'::jsonb)
                            WHEN ${keepExistingRuns}::boolean
                              THEN COALESCE(lane_progress->'lanes', '{"fast_sd":100,"hd":100,"fhd":100,"qhd":100}'::jsonb)
                            ELSE '{}'::jsonb
                          END
                        ) || jsonb_build_object(
                          CAST(${laneKey} AS TEXT),
                          GREATEST(
                            CASE
                              WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT)
                                THEN COALESCE((lane_progress->'lanes'->>CAST(${laneKey} AS TEXT))::int, 0)
                              ELSE 0
                            END,
                            CAST(${clampedPct} AS INTEGER)
                          )
                        )
                      ),
                      transcode_progress = CASE
                        WHEN COALESCE(lane_progress->>'run_id', '') = CAST(${TRANSCODE_RUN_ID} AS TEXT) THEN
                          GREATEST(
                            COALESCE(transcode_progress, 0),
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 0) END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'hd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'hd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'fhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'fhd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'qhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'qhd')::int, 0) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd'
                                  THEN GREATEST(COALESCE((lane_progress->'lanes'->>'uhd')::int, 0), CAST(${clampedPct} AS INTEGER))
                                  ELSE COALESCE((lane_progress->'lanes'->>'uhd')::int, 0) END) * 0.15
                              )::int
                            )
                          )
                        WHEN ${keepExistingRuns}::boolean THEN
                          GREATEST(
                            LEAST(95, COALESCE(transcode_progress, 70)),
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'fast_sd')::int, 100) END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'hd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'fhd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'qhd')::int, 100) END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd' THEN CAST(${clampedPct} AS INTEGER) ELSE COALESCE((lane_progress->'lanes'->>'uhd')::int, 0) END) * 0.15
                              )::int
                            )
                          )
                        ELSE
                          GREATEST(
                            10,
                            LEAST(
                              95,
                              10 + ROUND(
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fast_sd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.25 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'hd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'fhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'qhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15 +
                                (CASE WHEN CAST(${laneKey} AS TEXT) = 'uhd' THEN CAST(${clampedPct} AS INTEGER) ELSE 0 END) * 0.15
                              )::int
                            )
                          )
                      END,
                      status = CASE
                        WHEN status = 'READY'::video_status THEN 'READY'::video_status
                        ELSE CAST(${status} AS video_status)
                      END,
                      stage_detail = COALESCE(CAST(${stageDetail || null} AS TEXT), stage_detail),
                      error_message = CASE
                        WHEN CAST(${errorMsg} AS TEXT) <> '' THEN CAST(${errorMsg} AS TEXT)
                        WHEN COALESCE(lane_progress->>'run_id', '') <> CAST(${TRANSCODE_RUN_ID} AS TEXT) THEN ''
                        ELSE error_message
                      END,
                      source_cache = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN NULL ELSE source_cache END,
                      source_cache_br = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN NULL ELSE source_cache_br END,
                      m3u8_cache_br = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN NULL ELSE m3u8_cache_br END,
                      source_cache_items_count = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN 0 ELSE source_cache_items_count END,
                      source_cache_expires_at = CASE WHEN CAST(${invalidateCache} AS BOOLEAN) THEN 0 ELSE source_cache_expires_at END,
                      thumbnail_url = COALESCE(CAST(${extra.thumbnail_url ?? null} AS TEXT), thumbnail_url),
                      onedrive_folder_id = COALESCE(CAST(${extra.onedrive_folder_id ?? null} AS TEXT), onedrive_folder_id),
                      hls_folder_path = COALESCE(CAST(${extra.hls_folder_path ?? null} AS TEXT), hls_folder_path),
                      master_playlist_path = COALESCE(CAST(${extra.master_playlist_path ?? null} AS TEXT), master_playlist_path),
                      storyboard_vtt_path = COALESCE(CAST(${extra.storyboard_vtt_path ?? null} AS TEXT), storyboard_vtt_path),
                      duration = COALESCE(CAST(${safeDuration} AS INTEGER), duration),
                      resolution = COALESCE(CAST(${extra.resolution ?? null} AS TEXT), resolution),
                      fps = COALESCE(CAST(${safeFps} AS NUMERIC), fps),
                      codec = COALESCE(CAST(${extra.codec ?? null} AS TEXT), codec),
                      bitrate = COALESCE(CAST(${safeBitrate} AS INTEGER), bitrate),
                      audio_channels = COALESCE(CAST(${safeAudioChannels} AS INTEGER), audio_channels),
                      file_size_bytes = COALESCE(CAST(${safeFileSize} AS BIGINT), file_size_bytes),
                      updated_at = NOW()
                    WHERE id = ${vidNum}
                    RETURNING transcode_progress, status;
                `;
                if (extra.runner_specs) {
                    try {
                        await sql`UPDATE videos SET runner_specs = ${JSON.stringify(extra.runner_specs)}::jsonb WHERE id = ${vidNum};`;
                    } catch (_) {
                        try {
                            await sql`UPDATE videos SET runner_specs = ${JSON.stringify(extra.runner_specs)} WHERE id = ${vidNum};`;
                        } catch (_) { }
                    }
                }
            }

            const row = resultRows?.[0];
            console.log(
                `[DB UPDATE] ${targetTag} [${laneKey}:${clampedPct}%] Status: ${row?.status || status} | Overall: ${row?.transcode_progress ?? '?'}% | ${stageDetail}`
            );
            break;
        } catch (err) {
            if (attempt === 2) {
                console.error(`[DB UPDATE ERROR for #${vidNum}${versionNum ? ` v${versionNum}` : ''}]:`, err.message);
            }
            await new Promise((r) => setTimeout(r, 1500));
        }
    }
}

/**
 * Authoritative Final DB Status Update (used only by finalize / complete failure).
 */
async function setFinalDbStatus({ status, progress, stageDetail, errorMsg = '', extra = {}, failedJobs = [] }) {
    await ensureDbSchemaOnce();
    const safeProgress = Number.isFinite(Number(progress)) ? Math.max(0, Math.min(100, Math.round(Number(progress)))) : 0;
    const { safeAudioChannels } = sanitizeExtra(extra);

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const targetTag = versionNum ? `Video #${vidNum} (v${versionNum})` : `Video #${vidNum}`;
            console.log(`[DB FINAL] ${targetTag} Status: ${status} | Progress: ${safeProgress}% | ${stageDetail}`);

            if (versionNum) {
                const updatedRows = await sql`
                    UPDATE video_versions
                    SET
                      status = CAST(${status} AS TEXT),
                      transcode_progress = CAST(${safeProgress} AS INTEGER),
                      stage_detail = CAST(${stageDetail} AS TEXT),
                      error_message = CAST(${errorMsg} AS TEXT),
                      source_cache_br = NULL,
                      m3u8_cache_br = NULL,
                      source_cache_items_count = 0,
                      source_cache_expires_at = 0,
                      thumbnail_url = COALESCE(CAST(${extra.thumbnail_url ?? null} AS TEXT), thumbnail_url),
                      onedrive_folder_id = COALESCE(CAST(${extra.onedrive_folder_id ?? null} AS TEXT), onedrive_folder_id),
                      hls_folder_path = COALESCE(CAST(${extra.hls_folder_path ?? null} AS TEXT), hls_folder_path),
                      master_playlist_path = COALESCE(CAST(${extra.master_playlist_path ?? null} AS TEXT), master_playlist_path),
                      codec = COALESCE(CAST(${extra.codec ?? null} AS TEXT), codec),
                      audio_channels = COALESCE(CAST(${safeAudioChannels} AS INTEGER), audio_channels),
                      updated_at = NOW()
                    WHERE id = ${versionNum} AND video_id = ${vidNum}
                    RETURNING is_default, duration, resolution, fps, codec, bitrate, audio_channels, file_size_bytes;
                `;

                if (status === 'READY' && safeProgress === 100 && updatedRows?.[0]?.is_default) {
                    const dv = updatedRows[0];
                    await sql`
                        UPDATE videos
                        SET duration = COALESCE(CAST(${dv.duration ?? null} AS INTEGER), duration),
                            resolution = COALESCE(CAST(${dv.resolution ?? null} AS TEXT), resolution),
                            fps = COALESCE(CAST(${dv.fps ?? null} AS NUMERIC), fps),
                            codec = COALESCE(CAST(${dv.codec ?? null} AS TEXT), codec),
                            bitrate = COALESCE(CAST(${dv.bitrate ?? null} AS INTEGER), bitrate),
                            audio_channels = COALESCE(CAST(${dv.audio_channels ?? null} AS INTEGER), audio_channels),
                            file_size_bytes = COALESCE(CAST(${dv.file_size_bytes ?? null} AS BIGINT), file_size_bytes),
                            source_cache = NULL,
                            source_cache_br = NULL,
                            m3u8_cache_br = NULL,
                            source_cache_items_count = 0,
                            source_cache_expires_at = 0,
                            updated_at = NOW()
                        WHERE id = ${vidNum};
                    `.catch(() => { });
                }
            } else {
                await sql`
                    UPDATE videos
                    SET
                      lane_progress = (COALESCE(lane_progress, '{}'::jsonb) - 'repair') ||
                          jsonb_build_object('failed_jobs', ${JSON.stringify(failedJobs)}::jsonb),
                      status = CAST(${status} AS video_status),
                      transcode_progress = CAST(${safeProgress} AS INTEGER),
                      stage_detail = CAST(${stageDetail} AS TEXT),
                      error_message = CAST(${errorMsg} AS TEXT),
                      source_cache = NULL,
                      source_cache_br = NULL,
                      m3u8_cache_br = NULL,
                      source_cache_items_count = 0,
                      source_cache_expires_at = 0,
                      thumbnail_url = COALESCE(CAST(${extra.thumbnail_url ?? null} AS TEXT), thumbnail_url),
                      onedrive_folder_id = COALESCE(CAST(${extra.onedrive_folder_id ?? null} AS TEXT), onedrive_folder_id),
                      hls_folder_path = COALESCE(CAST(${extra.hls_folder_path ?? null} AS TEXT), hls_folder_path),
                      master_playlist_path = COALESCE(CAST(${extra.master_playlist_path ?? null} AS TEXT), master_playlist_path),
                      codec = COALESCE(CAST(${extra.codec ?? null} AS TEXT), codec),
                      audio_channels = COALESCE(CAST(${safeAudioChannels} AS INTEGER), audio_channels),
                      updated_at = NOW()
                    WHERE id = ${vidNum};
                `;
            }
            break;
        } catch (err) {
            if (attempt === 2) {
                console.error(`[DB FINAL ERROR for #${vidNum}${versionNum ? ` v${versionNum}` : ''}]:`, err.message);
            }
            await new Promise((r) => setTimeout(r, 1500));
        }
    }
}

async function recordLaneError(errorMsg) {
    await ensureDbSchemaOnce();
    try {
        if (versionNum) {
            await sql`
                UPDATE video_versions
                SET error_message = CASE
                  WHEN COALESCE(error_message, '') = '' THEN CAST(${errorMsg} AS TEXT)
                  ELSE error_message || chr(10) || CAST(${errorMsg} AS TEXT)
                END,
                updated_at = NOW()
                WHERE id = ${versionNum} AND video_id = ${vidNum};
            `;
        } else {
            await sql`
                UPDATE videos
                SET error_message = CASE
                  WHEN COALESCE(error_message, '') = '' THEN CAST(${errorMsg} AS TEXT)
                  ELSE error_message || chr(10) || CAST(${errorMsg} AS TEXT)
                END,
                updated_at = NOW()
                WHERE id = ${vidNum};
            `;
        }
    } catch (_) { }
}

function normalizeQualitiesList(rawList) {
    let arr = rawList;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr); } catch { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    const byName = new Map();
    const keepExistingRuns = typeof MERGE_EXISTING_QUALITIES !== 'undefined' && MERGE_EXISTING_QUALITIES;
    for (const item of arr) {
        if (!item || !item.name) continue;
        if (!keepExistingRuns && item.run_id && item.run_id !== TRANSCODE_RUN_ID) continue;
        byName.set(String(item.name), {
            name: String(item.name),
            width: Number(item.width) || 0,
            height: Number(item.height) || 0,
            ...(item.tier ? { tier: Number(item.tier) } : {}),
            bitrate: Number(item.bitrate) || 0,
            is_hdr: Boolean(item.is_hdr),
            is_fmp4: Boolean(item.is_fmp4 || item.is_hdr),
            hdr_type: item.hdr_type || null,
            ...(item.hevc_codec ? { hevc_codec: item.hevc_codec } : {}),
            ...(item.hdr_codec ? { hdr_codec: item.hdr_codec } : {}),
            ...(item.dolby_vision ? { dolby_vision: item.dolby_vision } : {}),
            ...(item.atmos_audio ? { atmos_audio: item.atmos_audio } : {}),
            audio_channels: item.audio_channels != null ? Number(item.audio_channels) : null,
            audio_layout: item.audio_layout || null,
            hires_audio: item.hires_audio && typeof item.hires_audio === 'object' ? item.hires_audio : null,
        });
    }
    return Array.from(byName.values()).sort((a, b) => a.bitrate - b.bitrate);
}

async function readRunQualitiesFromDb() {
    await ensureDbSchemaOnce();
    const rows = versionNum
        ? await sql`SELECT ready_qualities FROM video_versions WHERE id = ${versionNum} AND video_id = ${vidNum} LIMIT 1;`
        : await sql`SELECT ready_qualities FROM videos WHERE id = ${vidNum} LIMIT 1;`;
    return normalizeQualitiesList(rows?.[0]?.ready_qualities);
}

/**
 * Atomically registers newly completed qualities in Neon DB for this run,
 * builds the merged master.m3u8, uploads it to OneDrive, and verifies no
 * concurrent lane added a quality while our upload was in flight.
 */
async function registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, newQualities) {
    await ensureDbSchemaOnce();
    const withRun = newQualities.map((q) => ({
        name: q.name,
        width: q.width,
        height: q.height,
        ...(q.tier ? { tier: q.tier } : {}),
        bitrate: q.bitrate,
        is_hdr: Boolean(q.is_hdr),
        is_fmp4: Boolean(q.is_fmp4 || q.is_hdr),
        hdr_type: q.hdr_type || null,
        ...(q.hevc_codec ? { hevc_codec: q.hevc_codec } : {}),
        ...(q.hdr_codec ? { hdr_codec: q.hdr_codec } : {}),
        ...(q.dolby_vision ? { dolby_vision: q.dolby_vision } : {}),
        ...(q.atmos_audio ? { atmos_audio: q.atmos_audio } : {}),
        audio_channels: q.audio_channels != null ? Number(q.audio_channels) : null,
        audio_layout: q.audio_layout || null,
        ...(q.hires_audio ? { hires_audio: q.hires_audio } : {}),
        run_id: TRANSCODE_RUN_ID,
    }));
    const keepExistingRuns = typeof MERGE_EXISTING_QUALITIES !== 'undefined' && MERGE_EXISTING_QUALITIES;
    const namesToReplace = withRun.map((q) => q.name);
    const payloadJson = JSON.stringify(withRun);

    let mergedQualities = [];
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const rows = versionNum
                ? await sql`
                    UPDATE video_versions
                    SET
                      ready_qualities = COALESCE(
                        (
                          SELECT jsonb_agg(elem)
                          FROM jsonb_array_elements(COALESCE(video_versions.ready_qualities, '[]'::jsonb)) elem
                          WHERE (${keepExistingRuns}::boolean OR elem->>'run_id' = ${TRANSCODE_RUN_ID})
                            AND NOT (elem->>'name' = ANY(${namesToReplace}::text[]))
                        ),
                        '[]'::jsonb
                      ) || ${payloadJson}::jsonb,
                      source_cache_br = NULL,
                      m3u8_cache_br = NULL,
                      source_cache_items_count = 0,
                      source_cache_expires_at = 0,
                      updated_at = NOW()
                    WHERE id = ${versionNum} AND video_id = ${vidNum}
                    RETURNING ready_qualities;
                `
                : await sql`
                    UPDATE videos
                    SET
                      ready_qualities = COALESCE(
                        (
                          SELECT jsonb_agg(elem)
                          FROM jsonb_array_elements(COALESCE(videos.ready_qualities, '[]'::jsonb)) elem
                          WHERE (${keepExistingRuns}::boolean OR elem->>'run_id' = ${TRANSCODE_RUN_ID})
                            AND NOT (elem->>'name' = ANY(${namesToReplace}::text[]))
                        ),
                        '[]'::jsonb
                      ) || ${payloadJson}::jsonb,
                      source_cache = NULL,
                      source_cache_br = NULL,
                      m3u8_cache_br = NULL,
                      source_cache_items_count = 0,
                      source_cache_expires_at = 0,
                      updated_at = NOW()
                    WHERE id = ${vidNum}
                    RETURNING ready_qualities;
                `;
            mergedQualities = normalizeQualitiesList(rows?.[0]?.ready_qualities);
            break;
        } catch (err) {
            if (attempt === 2) throw err;
            await new Promise((r) => setTimeout(r, 1200));
        }
    }

    const masterPath = path.join(hlsOutputDir, 'master.m3u8');
    let publishedMaster = '';
    for (let syncTry = 0; syncTry < 6; syncTry++) {
        const master = buildMasterM3U8(mergedQualities);
        if (mergedQualities.length && master !== publishedMaster) {
            fs.writeFileSync(masterPath, master);
            try {
                await uploadFileToOneDrive(
                    driveId,
                    streamFolderId,
                    'master.m3u8',
                    masterPath,
                    { retryConflict: syncTry >= 5 }
                );
                publishedMaster = master;
            } catch (err) {
                if (syncTry < 5 && /\(409\)|resourceModified/i.test(String(err?.message || ''))) {
                    const waitMs = 350 * (syncTry + 1) + Math.floor(Math.random() * 500);
                    console.warn(`⏳ [master.m3u8 409 Conflict] Another lane updated master.m3u8 concurrently; re-syncing DB in ${waitMs}ms (try ${syncTry + 1}/6)...`);
                    await new Promise((r) => setTimeout(r, waitMs));
                    const refreshed = await readRunQualitiesFromDb();
                    if (refreshed.length > 0) mergedQualities = refreshed;
                    continue;
                }
                throw err;
            }
        }
        // Re-check DB once in case another lane registered a new quality during our PUT
        const latest = await readRunQualitiesFromDb();
        if (!latest.length || buildMasterM3U8(latest) === publishedMaster) {
            return latest.length > 0 ? latest : mergedQualities;
        }
        mergedQualities = latest;
    }

    return mergedQualities;
}

// 3. Microsoft Graph API Helpers (Auto-refresh Token ป้องกัน Token หมดอายุกลางคัน)
let cachedToken = null;
let tokenExpiresAt = 0;

async function getGraphToken() {
    const now = Date.now();
    if (cachedToken && tokenExpiresAt > now + 120000) {
        return cachedToken;
    }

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
        const err = await res.text();
        throw new Error(`Failed to obtain Graph token (${res.status}): ${err}`);
    }

    const data = await res.json();
    cachedToken = data.access_token;
    tokenExpiresAt = now + (data.expires_in || 3600) * 1000;
    return cachedToken;
}

async function getUserDriveId() {
    const token = await getGraphToken();
    const res = await fetchWithRetry(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(ONEDRIVE_USER_ID)}/drive`, {
        headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`Failed to get OneDrive Drive ID (${res.status}): ${err}`);
    }

    const data = await res.json();
    return data.id;
}

async function ensureFolderExists(driveId, folderPath) {
    const token = await getGraphToken();
    const cleanPath = folderPath.replace(/^\/+|\/+$/g, '');
    if (!cleanPath) return 'root';

    const checkRes = await fetchWithRetry(
        `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodeURIComponent(cleanPath)}`,
        { headers: { Authorization: `Bearer ${token}` } }
    );

    if (checkRes.ok) {
        const data = await checkRes.json();
        return data.id;
    }

    const segments = cleanPath.split('/').filter(Boolean);
    let currentParentId = 'root';

    for (const seg of segments) {
        const checkSegUrl = currentParentId === 'root'
            ? `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodeURIComponent(seg)}`
            : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${currentParentId}:/${encodeURIComponent(seg)}`;

        const segRes = await fetchWithRetry(checkSegUrl, { headers: { Authorization: `Bearer ${token}` } });
        if (segRes.ok) {
            const segData = await segRes.json();
            currentParentId = segData.id;
        } else {
            const createUrl = currentParentId === 'root'
                ? `https://graph.microsoft.com/v1.0/drives/${driveId}/root/children`
                : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${currentParentId}/children`;

            const createRes = await fetchWithRetry(createUrl, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name: seg,
                    folder: {},
                    '@microsoft.graph.conflictBehavior': 'fail',
                }),
            });

            if (createRes.status === 409 || createRes.status === 423) {
                // Concurrent lane created this folder at the exact same moment -> retry lookup cleanly
                let resolvedId = null;
                let lastErrText = '';
                for (let retry = 0; retry < 4; retry++) {
                    await new Promise((r) => setTimeout(r, 400 * (retry + 1)));
                    const fetchRes = await fetchWithRetry(checkSegUrl, {
                        headers: { Authorization: `Bearer ${await getGraphToken()}` },
                    });
                    if (fetchRes.ok) {
                        const fetched = await fetchRes.json();
                        resolvedId = fetched.id;
                        break;
                    }
                    lastErrText = await fetchRes.text();
                }
                if (!resolvedId) {
                    throw new Error(`Failed to resolve existing folder "${seg}" after conflict: ${lastErrText}`);
                }
                currentParentId = resolvedId;
            } else if (!createRes.ok) {
                const err = await createRes.text();
                throw new Error(`Failed to create folder "${seg}" (${createRes.status}): ${err}`);
            } else {
                const created = await createRes.json();
                currentParentId = created.id;
            }
        }
    }

    return currentParentId;
}

async function uploadFileToOneDrive(driveId, folderId, fileName, filePath, options = {}) {
    const maxConflictRetries = options.retryConflict === false ? 0 : 4;
    const stat = await fs.promises.stat(filePath);
    const fileSize = stat.size;

    if (fileSize < 4 * 1024 * 1024) {
        const fileBuffer = await fs.promises.readFile(filePath);
        const lowerName = fileName.toLowerCase();
        const contentType = lowerName.endsWith('.m3u8')
            ? 'application/vnd.apple.mpegurl'
            : lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')
                ? 'image/jpeg'
                : lowerName.endsWith('.vtt')
                    ? 'text/vtt'
                    : lowerName.endsWith('.m4s')
                        ? 'video/iso.segment'
                        : lowerName.endsWith('.mp4')
                            ? 'video/mp4'
                            : lowerName.endsWith('.wav')
                                ? 'audio/wav'
                                : lowerName.endsWith('.flac')
                                    ? 'audio/flac'
                                    : 'video/mp2t';

        const url = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`;
        for (let conflictTry = 0; conflictTry <= maxConflictRetries; conflictTry++) {
            const token = await getGraphToken();
            const res = await fetchWithRetry(url, {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Length': fileSize.toString(),
                    'Content-Type': contentType,
                },
                body: fileBuffer,
            });

            if (res.status === 409 && conflictTry < maxConflictRetries) {
                const waitMs = 400 * (conflictTry + 1) + Math.floor(Math.random() * 500);
                console.warn(`⏳ [OneDrive 409 Conflict] ${fileName} modified concurrently; retrying in ${waitMs}ms (${conflictTry + 1}/${maxConflictRetries})...`);
                await new Promise((r) => setTimeout(r, waitMs));
                continue;
            }
            if (!res.ok) {
                const err = await res.text();
                throw new Error(`Failed to upload ${fileName} (${res.status}): ${err}`);
            }
            return await res.json();
        }
    }

    // Files >= 4MB use chunked upload sessions streamed directly from disk.
    const sessionUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/createUploadSession`;
    let sessionRes = null;
    for (let conflictTry = 0; conflictTry <= maxConflictRetries; conflictTry++) {
        const token = await getGraphToken();
        sessionRes = await fetchWithRetry(sessionUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                item: {
                    '@microsoft.graph.conflictBehavior': 'replace',
                    name: fileName,
                },
            }),
        });
        if (sessionRes.status === 409 && conflictTry < maxConflictRetries) {
            const waitMs = 400 * (conflictTry + 1) + Math.floor(Math.random() * 500);
            console.warn(`⏳ [OneDrive 409 Conflict] Upload session for ${fileName} conflicted; retrying in ${waitMs}ms (${conflictTry + 1}/${maxConflictRetries})...`);
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
        }
        break;
    }

    if (!sessionRes.ok) {
        const err = await sessionRes.text();
        throw new Error(`Failed to create upload session for ${fileName} (${sessionRes.status}): ${err}`);
    }

    const { uploadUrl } = await sessionRes.json();
    const CHUNK_SIZE = 10 * 1024 * 1024;
    const chunkBuf = Buffer.allocUnsafe(CHUNK_SIZE);
    let offset = 0;
    let uploadResult = null;
    const fh = await fs.promises.open(filePath, 'r');

    try {
        while (offset < fileSize) {
            const toRead = Math.min(CHUNK_SIZE, fileSize - offset);
            const { bytesRead } = await fh.read(chunkBuf, 0, toRead, offset);
            if (bytesRead <= 0) break;
            const end = offset + bytesRead;
            const chunk = chunkBuf.subarray(0, bytesRead);

            const putRes = await fetchWithRetry(uploadUrl, {
                method: 'PUT',
                headers: {
                    'Content-Length': bytesRead.toString(),
                    'Content-Range': `bytes ${offset}-${end - 1}/${fileSize}`,
                },
                body: chunk,
            });

            if (putRes.status === 200 || putRes.status === 201) {
                uploadResult = await putRes.json();
                break;
            } else if (putRes.status === 202) {
                offset = end;
            } else {
                const err = await putRes.text();
                throw new Error(`Failed to upload chunk for ${fileName} (${putRes.status}): ${err}`);
            }
        }
    } finally {
        await fh.close().catch(() => { });
    }

    return uploadResult;
}

// อัปโหลดไฟล์ทั้งหมดใน Pass แบบ Parallel Concurrency โดยอัปโหลด .ts/.jpg/.vtt ก่อน แล้วค่อยอัปโหลด variant .m3u8 ปิดท้ายเสมอ
// (master.m3u8 จะอัปโหลดแยกผ่าน registerQualitiesAndPublishMaster เพื่อกัน race condition ข้าม Lane)
async function uploadBatchFilesAndCleanup(driveId, folderId, hlsOutputDir, fileNames, cleanupTsAfterUpload = true, passLabel = '') {
    const filtered = fileNames.filter((f) => f !== 'master.m3u8');
    const segmentAndAssetFiles = filtered.filter((f) => !f.endsWith('.m3u8'));
    const playlistFiles = filtered.filter((f) => f.endsWith('.m3u8'));

    if (passLabel) {
        await logger.log(
            `⬆️ ${passLabel}: กำลังอัปโหลด ${segmentAndAssetFiles.length} เซกเมนต์ + ${playlistFiles.length} playlist ขึ้น OneDrive (${UPLOAD_CONCURRENCY}x parallel)...`,
            { toDb: false }
        );
    }

    let uploadedCount = 0;
    let lastUploadLogAt = Date.now();
    await runWithConcurrency(segmentAndAssetFiles, UPLOAD_CONCURRENCY, async (f) => {
        const fullPath = path.join(hlsOutputDir, f);
        await uploadFileToOneDrive(driveId, folderId, f, fullPath);
        uploadedCount++;
        if (Date.now() - lastUploadLogAt > 5000 && segmentAndAssetFiles.length > 10) {
            lastUploadLogAt = Date.now();
            console.log(`   📤 Upload progress${passLabel ? ` (${passLabel})` : ''}: ${uploadedCount}/${segmentAndAssetFiles.length} files`);
        }
        if (
            cleanupTsAfterUpload &&
            (f.endsWith('.ts') || f.endsWith('.m4s') || f.startsWith('init_') || f.startsWith('sprite_') || f === PREVIEW_FILE_NAME)
        ) {
            try { fs.unlinkSync(fullPath); } catch (_) { }
        }
    });

    for (const f of playlistFiles) {
        await uploadFileToOneDrive(driveId, folderId, f, path.join(hlsOutputDir, f));
    }
}

/**
 * Generates a compact silent H.264 highlight reel (`preview.mp4`) from real moving
 * clips evenly sampled across 6% -> 92% of the video using parallel fast input seeking.
 */
async function generateHoverPreviewReel({ rawFilePath, outputPath, duration, srcWidth, srcHeight, sdToneMapChain = '' }) {
    const plan = computePreviewReelPlan(duration);
    if (!plan || !plan.starts.length) return null;

    const { width, height } = computePreviewDimensions(srcWidth, srcHeight);
    const clipsDir = path.join(path.dirname(outputPath), 'preview_clips');
    fs.mkdirSync(clipsDir, { recursive: true });
    const startMs = Date.now();
    const scaleChain = `fps=${PREVIEW_FPS},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1${sdToneMapChain},format=yuv420p`;

    const runQuick = (args, timeoutMs = 45000) =>
        new Promise((resolve, reject) => {
            const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
            let errText = '';
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    try { proc.kill('SIGKILL'); } catch (_) {}
                    reject(new Error(`preview clip timed out (${Math.round(timeoutMs / 1000)}s)`));
                }
            }, timeoutMs);
            proc.stderr.on('data', (d) => { if (errText.length < 1500) errText += d.toString(); });
            proc.on('error', (err) => {
                if (!settled) { settled = true; clearTimeout(timer); reject(err); }
            });
            proc.on('close', (code) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    if (code === 0) resolve();
                    else reject(new Error(errText.trim() || `ffmpeg exited ${code}`));
                }
            });
        });

    try {
        const clipTasks = plan.starts.map((startSec, idx) => ({
            idx,
            startSec,
            clipPath: path.join(clipsDir, `clip_${String(idx).padStart(2, '0')}.mp4`),
        }));
        const concurrency = Math.max(1, Math.min(4, os.cpus()?.length || 4, clipTasks.length));
        await runWithConcurrency(clipTasks, concurrency, async ({ startSec, clipPath }) => {
            await runQuick([
                '-y', '-v', 'error',
                '-ss', String(startSec),
                '-t', String(plan.clipDurationSec),
                '-i', rawFilePath,
                '-map', '0:V:0',
                '-an',
                '-vf', scaleChain,
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-profile:v', 'main',
                '-level', '3.1',
                '-crf', '28',
                '-maxrate', '480k',
                '-bufsize', '960k',
                '-g', String(PREVIEW_FPS * 2),
                '-keyint_min', String(PREVIEW_FPS * 2),
                '-sc_threshold', '0',
                '-pix_fmt', 'yuv420p',
                clipPath,
            ]);
        });

        const validClips = clipTasks
            .map((t) => t.clipPath)
            .filter((p) => fs.existsSync(p) && fs.statSync(p).size > 0);
        if (!validClips.length) return null;

        if (validClips.length === 1) {
            await runQuick([
                '-y', '-v', 'error',
                '-i', validClips[0],
                '-c', 'copy',
                '-movflags', '+faststart',
                outputPath,
            ]);
        } else {
            const listPath = path.join(clipsDir, 'concat.txt');
            fs.writeFileSync(
                listPath,
                validClips.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
                'utf8'
            );
            await runQuick([
                '-y', '-v', 'error',
                '-f', 'concat',
                '-safe', '0',
                '-i', listPath,
                '-c', 'copy',
                '-movflags', '+faststart',
                outputPath,
            ]);
        }

        const stat = fs.statSync(outputPath);
        return {
            bytes: stat.size,
            clipCount: validClips.length,
            clipDurationSec: plan.clipDurationSec,
            totalDurationSec: Number((validClips.length * plan.clipDurationSec).toFixed(1)),
            width,
            height,
            elapsedSec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
        };
    } finally {
        try {
            if (fs.existsSync(clipsDir)) fs.rmSync(clipsDir, { recursive: true, force: true });
        } catch (_) {}
    }
}

function formatTime(sec) {
    if (!sec || isNaN(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function probeVideo(inputTarget, timeoutMs = 30000, reader = null) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(val);
            }
        };

        const proc = spawn('ffprobe', [
            '-v', 'error',
            '-show_streams',
            '-show_format',
            '-of', 'json',
            inputTarget,
        ]);

        // A provider-requested pause is not a stalled ffprobe. Keep the same
        // active probe timeout and the workflow's outer job timeout.
        let accounted = reader?.deferredMs || 0;
        const checkTimeout = () => {
            const deferred = reader?.deferredMs || 0;
            if (deferred > accounted) {
                const extension = Math.min(deferred - accounted, 2 ** 31 - 1);
                accounted += extension;
                timer = setTimeout(checkTimeout, extension);
                return;
            }
            try { proc.kill('SIGKILL'); } catch (_) { }
            done({});
        };
        let timer = setTimeout(checkTimeout, timeoutMs);

        let out = '';
        proc.stdout.on('data', (d) => { out += d.toString(); });
        proc.on('close', () => {
            try { done(JSON.parse(out)); } catch { done({}); }
        });
        proc.on('error', () => done({}));
    });
}

const LOSSLESS_AUDIO_CODEC_RE = /^(?:pcm_|flac|alac|truehd|mlp|wavpack|ape|tta|tak|dsd_|shorten|wmalossless)/i;

function resolveAudioProfile(aStream) {
    if (!aStream) {
        return {
            hasAudio: false,
            srcAudioCodec: 'none',
            srcAudioChannels: 0,
            srcAudioLayout: 'none',
            srcSampleRate: 0,
            srcBitDepth: 0,
            audioChannels: 0,
            audioLayout: 'none',
            audioBitrateK: 0,
            audioLabel: 'No Audio',
            hiResEligible: false,
            hiResFormat: null,
            hiResFileName: null,
            hiResBitDepth: 0,
            hiResSampleRate: 0,
        };
    }

    const srcCodec = String(aStream.codec_name || '').toLowerCase();
    const srcProfile = String(aStream.profile || '');
    const srcChannels = Number(aStream.channels) || 2;
    const srcLayout = String(aStream.channel_layout || '').trim();
    const srcSampleRate = Number(aStream.sample_rate) || 48000;
    const sampleFmt = String(aStream.sample_fmt || '').toLowerCase();
    const rawBits = Number(aStream.bits_per_raw_sample) || Number(aStream.bits_per_sample) || 0;
    const inferredBits = rawBits > 0
        ? rawBits
        : /(?:s24|s32|flt|dbl)/i.test(sampleFmt)
            ? 24
            : 16;

    let baseProfile;
    if (srcChannels === 1) {
        baseProfile = {
            audioChannels: 1,
            audioLayout: 'mono',
            audioBitrateK: 128,
            audioLabel: '1.0 Mono',
        };
    } else if (srcChannels === 2) {
        baseProfile = {
            audioChannels: 2,
            audioLayout: 'stereo',
            audioBitrateK: 192,
            audioLabel: '2.0 Stereo',
        };
    } else if (srcChannels >= 3 && srcChannels <= 6) {
        baseProfile = {
            audioChannels: 6,
            audioLayout: '5.1',
            audioBitrateK: 384,
            audioLabel: '5.1 Surround',
        };
    } else {
        baseProfile = {
            audioChannels: 8,
            audioLayout: '7.1',
            audioBitrateK: 512,
            audioLabel: '7.1 Surround',
        };
    }

    // Smart Auto-Detect: Export Hi-Res Lossless track ONLY when source is genuine Lossless or Hi-Res (>48kHz / >=24-bit)
    const isLosslessCodec =
        LOSSLESS_AUDIO_CODEC_RE.test(srcCodec) ||
        (srcCodec === 'dts' && /(?:ma|lossless|hd)/i.test(srcProfile));
    const hiResEligible = isLosslessCodec || srcSampleRate > 48000 || rawBits >= 24;

    const hiResBitDepth = inferredBits >= 24 ? 24 : 16;
    const hiResSampleRate = Math.min(192000, Math.max(44100, srcSampleRate));

    return {
        hasAudio: true,
        srcAudioCodec: srcCodec || 'unknown',
        srcAudioChannels: srcChannels,
        srcAudioLayout: srcLayout || baseProfile.audioLayout,
        srcSampleRate,
        srcBitDepth: rawBits || inferredBits,
        ...baseProfile,
        hiResEligible,
        hiResFormat: hiResEligible ? 'flac' : null,
        hiResFileName: hiResEligible ? 'audio_hires.flac' : null,
        hiResBitDepth: hiResEligible ? hiResBitDepth : 0,
        hiResSampleRate: hiResEligible ? hiResSampleRate : 0,
    };
}

function buildAudioEncodeArgs(meta) {
    if (!meta?.hasAudio || !meta.audioChannels) {
        return ['-an'];
    }
    return [
        '-filter:a', `aformat=channel_layouts=${meta.audioLayout}`,
        '-c:a', 'aac',
        '-b:a', `${meta.audioBitrateK}k`,
        '-ar', '48000',
        '-ac', String(meta.audioChannels),
    ];
}

function buildHiResAudioEncodeArgs(meta, inputPath, outputPath) {
    const is24 = meta.hiResBitDepth >= 24;
    return [
        '-y', '-threads', '0', '-i', inputPath,
        '-vn', '-map', '0:a:0',
        '-filter:a', `aformat=channel_layouts=${meta.audioLayout}`,
        '-c:a', 'flac', '-compression_level', '5',
        '-sample_fmt', is24 ? 's32' : 's16',
        ...(is24 ? ['-bits_per_raw_sample', '24'] : []),
        '-ar', String(meta.hiResSampleRate),
        '-ac', String(meta.audioChannels),
        outputPath,
    ];
}

async function exportAndUploadHiResAudio({ driveId, streamFolderId, hlsOutputDir, rawFilePath, meta }) {
    if (!meta?.hiResEligible || !meta.hiResFileName) return null;

    const outPath = path.join(hlsOutputDir, meta.hiResFileName);
    const rateKhz = (meta.hiResSampleRate / 1000).toFixed(meta.hiResSampleRate % 1000 === 0 ? 0 : 1);

    try {
        await logger.log(
            `🎧 Hi-Res Audio: กำลังสกัดเสียง FLAC Lossless (${meta.hiResBitDepth}-bit / ${rateKhz} kHz • ${meta.audioLabel})...`
        );
        const args = buildHiResAudioEncodeArgs(meta, rawFilePath, outPath);
        await runFFmpeg(args, null, 'Hi-Res Audio (FLAC Lossless)', meta.duration);

        const stat = await fs.promises.stat(outPath);
        const sizeMb = (stat.size / (1024 * 1024)).toFixed(1);
        await logger.log(`⬆️ Hi-Res Audio: กำลังอัปโหลด ${meta.hiResFileName} (${sizeMb} MB) ขึ้น OneDrive...`);
        await uploadFileToOneDrive(driveId, streamFolderId, meta.hiResFileName, outPath);

        const hiResInfo = {
            format: meta.hiResFormat,
            file: meta.hiResFileName,
            bits: meta.hiResBitDepth,
            rate: meta.hiResSampleRate,
            channels: meta.audioChannels,
            layout: meta.audioLayout,
            bytes: stat.size,
        };
        await logger.log(
            `✅ อัปโหลดเสียง Hi-Res Lossless สำเร็จ: ${meta.hiResFileName} (${meta.hiResBitDepth}-bit/${rateKhz}kHz • ${meta.audioLabel} • ${sizeMb} MB)`,
            { level: 'success' }
        );
        return hiResInfo;
    } catch (err) {
        await logger.log(`⚠️ ข้ามการสกัดเสียง Hi-Res Lossless (${err.message}) — สตรีม AAC หลักยังทำงานปกติ`, {
            level: 'warn',
        });
        return null;
    } finally {
        if (fs.existsSync(outPath)) {
            try { fs.unlinkSync(outPath); } catch (_) { }
        }
    }
}

function parseRatioNum(val, fallback = 0) {
    if (val == null) return fallback;
    if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
    const str = String(val).trim();
    if (!str) return fallback;
    if (str.includes('/')) {
        const [n, d] = str.split('/').map(Number);
        return d && Number.isFinite(n / d) ? n / d : fallback;
    }
    const num = Number(str);
    return Number.isFinite(num) ? num : fallback;
}

function extractHdr10Metadata(vStream, isHdr, hdrType) {
    if (!isHdr || hdrType === 'HLG') {
        return {
            hdrMasteringDisplay: null,
            x265MasteringDisplay: null,
            hdrContentLight: null,
            hdrMaxNits: 0,
            hdrMaxCll: 0,
        };
    }
    const sideList = Array.isArray(vStream?.side_data_list) ? vStream.side_data_list : [];
    const mdcv = sideList.find((sd) => /mastering display/i.test(String(sd?.side_data_type || '')));
    const cll = sideList.find((sd) => /content light level/i.test(String(sd?.side_data_type || '')));

    let gx = 0.265, gy = 0.69, bx = 0.15, by = 0.06, rx = 0.68, ry = 0.32, wpx = 0.3127, wpy = 0.329;
    let maxLum = 1000, minLum = 0.0001;
    if (mdcv) {
        gx = parseRatioNum(mdcv.green_x, 0.265);
        gy = parseRatioNum(mdcv.green_y, 0.69);
        bx = parseRatioNum(mdcv.blue_x, 0.15);
        by = parseRatioNum(mdcv.blue_y, 0.06);
        rx = parseRatioNum(mdcv.red_x, 0.68);
        ry = parseRatioNum(mdcv.red_y, 0.32);
        wpx = parseRatioNum(mdcv.white_point_x, 0.3127);
        wpy = parseRatioNum(mdcv.white_point_y, 0.329);
        maxLum = Math.max(100, parseRatioNum(mdcv.max_luminance, 1000));
        minLum = Math.max(0.0001, parseRatioNum(mdcv.min_luminance, 0.0001));
    }
    const hdrMaxNits = Math.round(maxLum);
    const hdrMasteringDisplay = `G(${gx.toFixed(4)},${gy.toFixed(4)})B(${bx.toFixed(4)},${by.toFixed(4)})R(${rx.toFixed(4)},${ry.toFixed(4)})WP(${wpx.toFixed(4)},${wpy.toFixed(4)})L(${maxLum.toFixed(4)},${minLum.toFixed(4)})`;
    // x265 expects SMPTE ST 2086 integer units (chromaticity * 50000, luminance * 10000)
    const x265MasteringDisplay = `G(${Math.round(gx * 50000)},${Math.round(gy * 50000)})B(${Math.round(bx * 50000)},${Math.round(by * 50000)})R(${Math.round(rx * 50000)},${Math.round(ry * 50000)})WP(${Math.round(wpx * 50000)},${Math.round(wpy * 50000)})L(${Math.round(maxLum * 10000)},${Math.max(1, Math.round(minLum * 10000))})`;

    let hdrMaxCll = 1000;
    let hdrMaxFall = 400;
    if (cll) {
        const mc = Number(cll.max_content) || 0;
        const ma = Number(cll.max_average) || 0;
        if (mc > 0) hdrMaxCll = Math.round(mc);
        if (ma > 0) hdrMaxFall = Math.round(ma);
    }
    const hdrContentLight = `${hdrMaxCll},${hdrMaxFall}`;
    return { hdrMasteringDisplay, x265MasteringDisplay, hdrContentLight, hdrMaxNits, hdrMaxCll };
}

let cachedHasZscale = null;
function hasZscaleFilter() {
    if (cachedHasZscale !== null) return cachedHasZscale;
    try {
        const out = execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 5000 });
        cachedHasZscale = /\bzscale\b/.test(out) && /\btonemap\b/.test(out);
    } catch {
        cachedHasZscale = false;
    }
    return cachedHasZscale;
}

function buildHdrToSdrToneMapChain(meta) {
    if (hasZscaleFilter()) {
        const tin = meta.hdrColorTrc || 'smpte2084';
        return `zscale=tin=${tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv`;
    }
    return 'colorspace=all=bt709:iall=bt2020:fast=1';
}

function buildX265HdrParams(meta, maxrateK, bufsizeK) {
    const isHlg = meta.hdrType === 'HLG';
    const parts = [
        'repeat-headers=1',
        'open-gop=0',
        ...(meta.dolbyVision?.supported ? ['scenecut=0'] : []),
        'colorprim=bt2020',
        `transfer=${isHlg ? 'arib-std-b67' : 'smpte2084'}`,
        'colormatrix=bt2020nc',
        'range=limited',
        `vbv-maxrate=${maxrateK}`,
        `vbv-bufsize=${bufsizeK}`,
    ];
    if (!isHlg) {
        parts.push('hdr10=1', 'hdr10-opt=1');
        if (meta.x265MasteringDisplay) parts.push(`master-display=${meta.x265MasteringDisplay}`);
        if (meta.hdrContentLight) parts.push(`max-cll=${meta.hdrContentLight}`);
    }
    return parts.join(':');
}

function buildHlsKeyframeArgs(meta, isSdPass) {
    // The Dolby Vision copy can only start a segment at an existing source keyframe.
    // Put keyframes at those same timestamps in the adaptive SDR and HDR encodes.
    if (meta.dolbyVision?.supported) {
        return [
            '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
            '-g', '65535', '-keyint_min', '1', '-sc_threshold', '0',
            '-force_key_frames', 'source', '-forced-idr', '1',
        ];
    }
    return isSdPass
        ? ['-g', meta.gopSize, '-keyint_min', meta.gopSize, '-sc_threshold', '0']
        : ['-g', meta.gopSize, '-force_key_frames', 'expr:gte(t,n_forced*4)'];
}

function parseProbeMeta(probeData) {
    const streams = probeData.streams || [];
    const vStream = streams.find((s) => s.codec_type === 'video') || streams[0] || {};
    const aStream = streams.find((s) => s.codec_type === 'audio') || null;
    const dolbyVision = getDolbyVisionSource(vStream);
    const codedWidth = Number(vStream.width) || 1920;
    const codedHeight = Number(vStream.height) || 1080;
    const hasDimensions = Number(vStream.width) > 0 && Number(vStream.height) > 0;
    const displayMatrix = vStream.side_data_list?.find((entry) => entry.side_data_type === 'Display Matrix');
    const rotation = Number(displayMatrix?.rotation ?? vStream.tags?.rotate);
    const rotated = Math.abs(rotation % 180) === 90;
    const srcWidth = rotated ? codedHeight : codedWidth;
    const srcHeight = rotated ? codedWidth : codedHeight;
    const duration = Math.round(parseFloat(probeData.format?.duration || vStream.duration || '0')) || 0;
    const audioProfile = resolveAudioProfile(aStream);

    let fps = 30;
    if (vStream.r_frame_rate) {
        const [num, den] = String(vStream.r_frame_rate).split('/').map(Number);
        fps = den ? Math.round((num / den) * 1000) / 1000 : Math.round((num || 30) * 1000) / 1000;
    }
    const colorTransfer = String(vStream.color_transfer || '').toLowerCase();
    const colorPrimaries = String(vStream.color_primaries || '').toLowerCase();
    const colorSpace = String(vStream.color_space || '').toLowerCase();
    const pixFmt = String(vStream.pix_fmt || 'yuv420p').toLowerCase();
    const isHdr =
        colorTransfer === 'smpte2084' ||
        colorTransfer === 'arib-std-b67' ||
        (colorPrimaries === 'bt2020' && pixFmt.includes('10'));
    const hdrType = colorTransfer === 'arib-std-b67' ? 'HLG' : isHdr ? 'PQ' : null;
    const hdrColorTrc = hdrType === 'HLG' ? 'arib-std-b67' : 'smpte2084';
    const hdr10Meta = extractHdr10Metadata(vStream, isHdr, hdrType);
    const sourceCodec = vStream.codec_name || 'h264';
    const codec = isHdr ? 'hevc' : 'h264';
    const rawFormatBitrate = probeData.format?.bit_rate ? parseInt(probeData.format.bit_rate, 10) : 0;
    const rawVideoStreamBitrate = parseInt(
        vStream.bit_rate || vStream.tags?.BPS || vStream.tags?.['BPS-eng'] || '0',
        10
    ) || 0;
    const rawAudioStreamBitrate = parseInt(
        aStream?.bit_rate || aStream?.tags?.BPS || aStream?.tags?.['BPS-eng'] || '0',
        10
    ) || 0;
    const bitrate = rawFormatBitrate > 0
        ? Math.round(rawFormatBitrate)
        : (rawVideoStreamBitrate > 0 ? Math.round(rawVideoStreamBitrate) : 0);
    const videoBitrate = rawVideoStreamBitrate > 0
        ? Math.round(rawVideoStreamBitrate)
        : rawFormatBitrate > 0
            ? Math.max(
                1,
                Math.round(
                    rawAudioStreamBitrate > 0 && rawFormatBitrate > rawAudioStreamBitrate * 1.15
                        ? rawFormatBitrate - rawAudioStreamBitrate
                        : rawFormatBitrate
                )
            )
            : 0;

    const resolutionLabel = getSourceResolutionLabel(srcWidth, srcHeight);

    const gopSize = String(fps > 0 ? Math.round(fps * 2) : 60);
    return {
        srcWidth,
        srcHeight,
        hasDimensions,
        duration,
        fps,
        codec,
        sourceCodec,
        copyTier: isHdr || dolbyVision || rotation || streams.filter(s => s.codec_type === 'video').length !== 1
            ? null : copyTier(vStream, videoBitrate),
        bitrate,
        videoBitrate,
        resolutionLabel,
        gopSize,
        pixFmt,
        colorSpace,
        colorTransfer,
        colorPrimaries,
        isHdr,
        dolbyVision,
        hasAtmos: vStream.codec_name === 'hevc' && !dolbyVision
            && aStream?.codec_name === 'eac3' && aStream.profile === 'Dolby Digital Plus + Dolby Atmos',
        hdrType,
        hdrColorTrc,
        ...hdr10Meta,
        ...audioProfile,
    };
}

function runFFmpeg(args, onProgress, stepLabel = '', durationSec = 0, options = {}) {
    return new Promise((resolve, reject) => {
        const startedAt = Date.now();
        let lastConsoleLogAt = 0;
        if (stepLabel) {
            console.log(`🎞️ [FFmpeg Start] ${stepLabel}...`);
        }
        const spawnOpts = options?.cwd ? { cwd: options.cwd } : undefined;
        const proc = spawn('ffmpeg', args, spawnOpts);
        let stderr = '';
        const diagnostics = [];
        proc.stderr.on('data', (d) => {
            const str = d.toString();
            for (const line of str.split(/[\r\n]+/)) {
                if (/error|corrupt|premature|invalid|failed|input\/output|no space|ended prematurely|timed out/i.test(line)) {
                    diagnostics.push(line.replace(/https?:\/\/\S+/gi, '[URL]').slice(0, 400));
                    if (diagnostics.length > 8) diagnostics.shift();
                }
            }
            stderr += str;
            if (stderr.length > 10000) stderr = stderr.slice(-5000);
            const timeMatch = str.match(/time=(\d+):(\d+):(\d+\.\d+)/);
            if (timeMatch) {
                const sec = parseInt(timeMatch[1], 10) * 3600 + parseInt(timeMatch[2], 10) * 60 + parseFloat(timeMatch[3]);
                const speedMatch = str.match(/speed=\s*([\d.]+x)/);
                const speedText = speedMatch ? ` (${speedMatch[1]})` : '';
                if (stepLabel && Date.now() - lastConsoleLogAt >= 6000) {
                    lastConsoleLogAt = Date.now();
                    const pctText = durationSec > 0 ? `${Math.min(99, Math.round((sec / durationSec) * 100))}% ` : '';
                    console.log(
                        `   ⏱️ [${stepLabel}] ${pctText}${formatDurationShort(sec)}${durationSec > 0 ? ` / ${formatDurationShort(durationSec)}` : ''}${speedText}`
                    );
                }
                if (onProgress) onProgress(sec);
            }
        });
        proc.on('close', (code) => {
            const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
            if (code === 0) {
                if (stepLabel) console.log(`✅ [FFmpeg Done] ${stepLabel} (${elapsedSec}s)`);
                resolve();
            } else {
                const details = diagnostics.join('\n');
                const reason = (details || stderr.slice(-500)).replace(/https?:\/\/\S+/gi, '[URL]');
                reject(new Error(`FFmpeg exited with code ${code}: ${reason.slice(0, 1200)}`));
            }
        });
        proc.on('error', reject);
    });
}

function buildMasterM3U8(qualities) {
    const sorted = [...qualities].sort(
        (a, b) =>
            ((a.tier || Number(a.height)) - (b.tier || Number(b.height))) ||
            (Number(Boolean(a.is_hdr)) - Number(Boolean(b.is_hdr))) ||
            (Number(a.bitrate) - Number(b.bitrate))
    );
    const hasHdr = sorted.some((q) => q.is_hdr);
    const hasFmp4 = hasHdr || sorted.some((q) => q.is_fmp4);
    const audioSample = sorted.find((q) => q.audio_channels != null) || null;
    const hiResSample = sorted.find((q) => q.hires_audio && q.hires_audio.file)?.hires_audio || null;
    const lines = ['#EXTM3U', `#EXT-X-VERSION:${hasFmp4 ? 7 : 3}`];
    if (audioSample) {
        lines.push(
            `#EXT-X-TUBELOCK-AUDIO:CHANNELS=${audioSample.audio_channels},LAYOUT=${audioSample.audio_layout || 'stereo'}`
        );
    }
    if (hiResSample) {
        lines.push(
            `#EXT-X-TUBELOCK-HIRES:FORMAT=${hiResSample.format || 'wav'},FILE=${hiResSample.file},BITS=${hiResSample.bits || 24},RATE=${hiResSample.rate || 48000},CHANNELS=${hiResSample.channels || 2},LAYOUT=${hiResSample.layout || 'stereo'},BYTES=${hiResSample.bytes || 0}`
        );
    }
    const hasAudioTrack = !audioSample || audioSample.audio_channels > 0;
    const atmos = sorted.find((q) => q.atmos_audio)?.atmos_audio;
    if (atmos) {
        lines.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="tubelock-atmos",NAME="Dolby Atmos",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="${atmos.complexity}/JOC"`);
    }
    for (const q of sorted) {
        const tier = q.tier || q.height;
        const resolution = `RESOLUTION=${q.width}x${q.height}${q.tier ? `,X-TUBELOCK-QUALITY=${q.tier}` : ''}`;
        if (q.atmos_audio) {
            lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution},FRAME-RATE=${q.atmos_audio.fps.toFixed(3)},CODECS="${q.atmos_audio.videoCodec},ec-3",VIDEO-RANGE=${q.hdr_type || 'SDR'},AUDIO="tubelock-atmos"`);
        } else if (q.dolby_vision) {
            const { codecs, supplementalCodecs, videoRange, averageBandwidth, fps } = q.dolby_vision;
            lines.push(
                `#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},AVERAGE-BANDWIDTH=${averageBandwidth},${resolution},FRAME-RATE=${fps.toFixed(3)},CODECS="${codecs}",SUPPLEMENTAL-CODECS="${supplementalCodecs}",VIDEO-RANGE=${videoRange}`
            );
        } else if (q.hevc_codec) {
            const codecs = q.audio_channels > 0 ? q.hevc_codec + ',mp4a.40.2' : q.hevc_codec;
            lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution},CODECS="${codecs}",VIDEO-RANGE=SDR`);
        } else if (q.is_hdr) {
            const videoRange = q.hdr_type === 'HLG' ? 'HLG' : 'PQ';
            if (q.hdr_codec === 'av01') {
                // Backward compatibility for existing AV1 HDR renditions
                const trcCode = q.hdr_type === 'HLG' ? '18' : '16';
                const av1Level = tier >= 1440 ? '12' : tier >= 1080 ? '08' : tier >= 720 ? '05' : '04';
                const codecs = hasAudioTrack
                    ? `av01.0.${av1Level}M.10.0.110.09.${trcCode}.09.0,mp4a.40.2`
                    : `av01.0.${av1Level}M.10.0.110.09.${trcCode}.09.0`;
                lines.push(
                    `#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution},CODECS="${codecs}",VIDEO-RANGE=${videoRange}`
                );
            } else {
                // HEVC Main10 (hvc1) — universal hardware HDR10 on Android (Samsung/Snapdragon/Exynos), iOS/Safari, macOS & Windows
                const hevcLevel = tier >= 2160 ? 'L153' : tier >= 1440 ? 'L150' : tier >= 1080 ? 'L123' : 'L93';
                const codecs = hasAudioTrack
                    ? `hvc1.2.4.${hevcLevel}.B0,mp4a.40.2`
                    : `hvc1.2.4.${hevcLevel}.B0`;
                lines.push(
                    `#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution},CODECS="${codecs}",VIDEO-RANGE=${videoRange}`
                );
            }
        } else if (hasFmp4) {
            // Dual-tier SDR H.264 rendition inside an fMP4 master playlist (seamless SourceBuffer.changeType)
            const brK = Math.round((Number(q.bitrate) || 0) / 1000);
            const baseAvcHex = tier >= 1080 ? '2a' : tier >= 720 ? '1f' : tier >= 240 ? '1e' : '15';
            const avcHex =
                brK > 50000 ? '33'
                    : brK > 20000 ? '2a'
                        : brK > 14000 ? '28'
                            : (baseAvcHex === '1e' && brK > 10000) ? '1f'
                                : (baseAvcHex === '15' && brK > 4000) ? '1e'
                                    : baseAvcHex;
            const codecs = hasAudioTrack ? `avc1.6400${avcHex},mp4a.40.2` : `avc1.6400${avcHex}`;
            lines.push(
                `#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution},CODECS="${codecs}",VIDEO-RANGE=SDR`
            );
        } else {
            lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${q.bitrate},${resolution}`);
        }
        lines.push(`${q.name}.m3u8`);
    }
    return lines.join('\n') + '\n';
}

function formatVttTime(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec % 1) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function generateWebVTT({ duration, interval = 5, cols = 10, rows = 10, width = 160, height = 90, prefix = 'sprite_' }) {
    const totalFrames = Math.max(1, Math.ceil(duration / interval));
    const tilesPerSheet = cols * rows;
    let vtt = 'WEBVTT\n\n';

    for (let i = 0; i < totalFrames; i++) {
        const startSec = i * interval;
        const endSec = Math.min((i + 1) * interval, duration);
        const sheetIdx = Math.floor(i / tilesPerSheet) + 1;
        const sheetName = `${prefix}${String(sheetIdx).padStart(3, '0')}.jpg`;
        const indexInSheet = i % tilesPerSheet;
        const col = indexInSheet % cols;
        const row = Math.floor(indexInSheet / cols);
        const x = col * width;
        const y = row * height;

        vtt += `${formatVttTime(startSec)} --> ${formatVttTime(endSec)}\n`;
        vtt += `${sheetName}#xywh=${x},${y},${width},${height}\n\n`;
    }

    return vtt;
}

/**
 * Shared High-Sharpness Quality Pass for 720p / 1080p / 1440p / 2160p.
 * Preserves exact streaming bitrates while upgrading sharpness:
 * - `-preset fast` (subme=6, trellis=1, ref=2 -> active psy-rd)
 * - `flags=lanczos` + `-sws_flags lanczos`
 * - `-x264-params deblock=-1,-1` (prevents double-deblocking softness)
 * - `-force_key_frames expr:gte(t,n_forced*4)` (4s HLS segment alignment with scenecut I-frames enabled)
 */
async function runHighQualityPass({
    lane,
    passLabel,
    qualityName,
    tier,
    level,
    bitrateK,
    maxrateK,
    bufsizeK,
    manifestBitrate,
    rawFilePath,
    hlsOutputDir,
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    meta,
    lanePctStart,
    lanePctEnd,
    stagePrefix,
    forceMode,
    shard = null,
}) {
    const {
        duration,
        resolutionLabel,
        fps,
        codec,
        bitrate,
        isHdr,
        hdrType,
        hdrColorTrc,
        audioChannels,
        audioLayout,
        audioLabel,
    } = meta;
    const { width, height } = getRenditionDimensions(meta.srcWidth, meta.srcHeight, tier);
    const needsScale = width !== meta.srcWidth || height !== meta.srcHeight;
    const scaleFilter = needsScale ? `scale=w=${width}:h=${height}:flags=lanczos` : null;
    const audioArgs = buildAudioEncodeArgs(meta);
    // YouTube-style Dual-Range Tiering:
    // - On HDR sources: each high-res lane (1080p / 2K / 4K) encodes SDR H.264 first (fast universal unlock),
    //   then encodes True HEVC 10-bit HDR10 (hvc1 Main10 + MDCV/CLL) alongside it in master.m3u8!
    // - 144p–720p on HDR sources -> Hable Tone-Mapped H.264 8-bit SDR in fMP4.
    const encodeAsHdr = Boolean(isHdr && forceMode === 'hdr');
    const useFmp4 = Boolean(isHdr);
    const hevcPreset = tier >= 1440 ? 'veryfast' : 'faster';
    const x265Params = encodeAsHdr ? buildX265HdrParams(meta, maxrateK, bufsizeK) : null;
    const toneMapChain = isHdr && !encodeAsHdr ? buildHdrToSdrToneMapChain(meta) : null;

    const hdrVf = scaleFilter || 'null';
    const sdrVfParts = [];
    if (scaleFilter) sdrVfParts.push(scaleFilter);
    if (toneMapChain) sdrVfParts.push(toneMapChain);
    sdrVfParts.push('format=yuv420p');
    const sdrVf = sdrVfParts.join(',');

    const isShardedPass = Boolean(shard && Number(shard.count) > 1);
    const shardIdx = isShardedPass ? Number(shard.index) : 0;
    const shardCount = isShardedPass ? Number(shard.count) : 1;
    const shardStartSec = isShardedPass ? Math.max(0, Number(shard.startSec) || 0) : 0;
    const shardEndSec =
        isShardedPass && shard.endSec != null && Number(shard.endSec) > shardStartSec
            ? Number(shard.endSec)
            : null;
    const shardTargetDuration = isShardedPass
        ? (shardEndSec != null ? shardEndSec - shardStartSec : Math.max(1, duration - shardStartSec))
        : duration;
    const effectivePassLabel = isShardedPass ? `${passLabel} [Shard ${shardIdx + 1}/${shardCount}]` : passLabel;
    const segmentPrefix = isShardedPass
        ? getShardSegmentPrefix(qualityName, shardIdx)
        : `stream_${qualityName}_`;
    const initFileName = isShardedPass
        ? getShardInitFileName(qualityName, shardIdx)
        : `init_${qualityName}.mp4`;
    const playlistFileName = isShardedPass
        ? `${qualityName}_s${shardIdx}.m3u8`
        : `${qualityName}.m3u8`;

    const inputSeekArgs = isShardedPass && shardStartSec > 0 ? ['-ss', String(shardStartSec)] : [];
    const outputLimitArgs =
        isShardedPass && shardEndSec != null ? ['-t', String(shardEndSec - shardStartSec)] : [];
    // Avoid adding the B-frame reorder delay again at each 1080p fMP4
    // discontinuity. Keep both the tone-mapped and HDR tracks on the same clock.
    const shardTimestampArgs = isShardedPass && ['hd', 'fhd'].includes(lane) && useFmp4
        ? ['-avoid_negative_ts', 'disabled', '-hls_segment_options', 'movflags=+negative_cts_offsets']
        : [];
    const shardInfoSuffix = isShardedPass
        ? ` • Shard ${shardIdx + 1}/${shardCount} (${formatTime(shardStartSec)}–${shardEndSec != null ? formatTime(shardEndSec) : formatTime(duration)})`
        : '';

    const copy = !isShardedPass && !needsScale && !isHdr && meta.copyTier === tier;
    const hevcInit = copy && meta.sourceCodec === 'hevc' ? initFileName : null;
    let hevcCodec;
    await logger.log(
        copy ? effectivePassLabel + ' • ' + meta.sourceCodec + ' stream copy' : encodeAsHdr
            ? `⚡ ${effectivePassLabel}: กำลังหั่น ${qualityName} True HDR (${hdrType} • HEVC 10-bit hvc1 preset ${hevcPreset} + ${bitrateK}k • เสียง ${audioLabel}${shardInfoSuffix})...`
            : isHdr
                ? `⚡ ${effectivePassLabel}: กำลังหั่น ${qualityName} SDR (H.264 fMP4 + Hable HDR→SDR Tone-Map + ${bitrateK}k • เสียง ${audioLabel}${shardInfoSuffix})...`
                : `⚡ ${effectivePassLabel}: กำลังหั่น ${qualityName} (preset fast${needsScale ? ' + lanczos' : ' (native res)'} + ${bitrateK}k • เสียง ${audioLabel}${shardInfoSuffix})...`
    );

    const ffmpegArgs = encodeAsHdr
        ? [
            '-y', '-threads', '0', ...inputSeekArgs, '-i', rawFilePath,
            ...outputLimitArgs,
            '-vf', hdrVf,
            ...(needsScale ? ['-sws_flags', 'lanczos'] : []),
            '-pix_fmt', 'yuv420p10le',
            '-c:v', 'libx265', '-preset', hevcPreset,
            '-profile:v', 'main10',
            '-tag:v', 'hvc1',
            '-x265-params', x265Params,
            ...buildHlsKeyframeArgs(meta, false),
            '-b:v', `${bitrateK}k`, '-maxrate', `${maxrateK}k`, '-bufsize', `${bufsizeK}k`,
            '-color_primaries', 'bt2020',
            '-color_trc', hdrColorTrc,
            '-colorspace', 'bt2020nc',
            '-color_range', 'tv',
            ...audioArgs,
            '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
            '-hls_flags', 'independent_segments', '-hls_segment_type', 'fmp4',
            ...shardTimestampArgs,
            '-hls_fmp4_init_filename', initFileName,
            '-hls_segment_filename', `${segmentPrefix}%03d.m4s`,
            playlistFileName,
        ]
        : [
            '-y', '-threads', '0', ...inputSeekArgs, '-i', rawFilePath,
            ...outputLimitArgs,
            '-vf', sdrVf,
            ...(needsScale ? ['-sws_flags', 'lanczos'] : []),
            '-pix_fmt', 'yuv420p',
            '-c:v', 'libx264', '-preset', 'fast',
            '-profile:v', 'high', '-level', level,
            ...buildHlsKeyframeArgs(meta, false),
            '-x264-params', 'deblock=-1,-1',
            '-b:v', `${bitrateK}k`, '-maxrate', `${maxrateK}k`, '-bufsize', `${bufsizeK}k`,
            ...(isHdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'] : []),
            ...audioArgs,
            '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
            '-hls_flags', 'independent_segments',
            ...(useFmp4
                ? [
                    '-hls_segment_type', 'fmp4',
                    ...shardTimestampArgs,
                    '-hls_fmp4_init_filename', initFileName,
                    '-hls_segment_filename', `${segmentPrefix}%03d.m4s`,
                ]
                : [
                    '-hls_segment_type', 'mpegts',
                    '-hls_segment_filename', `${segmentPrefix}%03d.ts`,
                ]),
            playlistFileName,
        ];

    let lastProgressUpdate = 0;
    let progressInFlight = false;
    const execute = args => runFFmpeg(
        isShardedPass && String(rawFilePath).startsWith('http://127.0.0.1:') ? ['-xerror', ...args] : args,
        (sec) => {
            if (!progressInFlight && Date.now() - lastProgressUpdate > 4000 && shardTargetDuration > 0) {
                lastProgressUpdate = Date.now();
                progressInFlight = true;
                const pct = Math.min(99, Math.round((sec / shardTargetDuration) * 100));
                const lanePct = Math.min(
                    lanePctEnd - 2,
                    lanePctStart + Math.round((pct / 100) * Math.max(1, lanePctEnd - lanePctStart - 2))
                );
                updateLaneProgress({
                    lane,
                    lanePct,
                    slicePct: isHdr ? (encodeAsHdr ? 40 + pct * 0.6 : pct * 0.4) : pct,
                    status: 'TRANSCODING',
                    stageDetail: `${stagePrefix}${isShardedPass ? ` [Shard ${shardIdx + 1}/${shardCount}]` : ''}${encodeAsHdr ? ' [HDR HEVC]' : isHdr ? ' [SDR Tone-Map]' : ''}: ${pct}% (${formatTime(sec)} / ${formatTime(shardTargetDuration)} นาที)`,
                }).finally(() => {
                    progressInFlight = false;
                });
            }
        },
        effectivePassLabel,
        shardTargetDuration,
        { cwd: hlsOutputDir }
    );

    if (copy) {
        try {
            await execute(copyHlsArgs(rawFilePath, audioArgs, segmentPrefix, playlistFileName, hevcInit));
            if (hevcInit) {
                const init = fs.readFileSync(path.join(hlsOutputDir, hevcInit));
                hevcCodec = formatHevcCodec(readHevcConfiguration(init));
            }
            manifestBitrate = checkCopyPlaylist(hlsOutputDir, playlistFileName, duration);
        } catch (error) {
            hevcCodec = null;
            await logger.log('Copy failed, encoding instead: ' + error.message, { level: 'warn' });
            for (const name of fs.readdirSync(hlsOutputDir)) {
                if (name === playlistFileName || name === hevcInit || (name.startsWith(segmentPrefix) && /\.(ts|m4s)$/.test(name))) {
                    fs.unlinkSync(path.join(hlsOutputDir, name));
                }
            }
            await execute(ffmpegArgs);
        }
    } else {
        await execute(ffmpegArgs);
    }

    if (isShardedPass) {
        const localM3u8Path = path.join(hlsOutputDir, playlistFileName);
        const m3u8Text = fs.readFileSync(localM3u8Path, 'utf8');
        const parsedShard = parseHlsShardManifest(m3u8Text, {
            shardIndex: shardIdx,
            shardCount,
            qualityName,
            isFmp4: useFmp4,
        });
        if (shardTargetDuration > 0 && Math.abs(parsedShard.totalDurationSec - shardTargetDuration) > 2) {
            throw Error('Unexpected shard duration: ' + parsedShard.totalDurationSec);
        }
        const manifestJsonName = getShardManifestFileName(qualityName, shardIdx);
        const manifestPayload = {
            ...parsedShard,
            runId: TRANSCODE_RUN_ID,
            qualityMeta: {
                name: qualityName,
                width,
                height,
                tier,
                bitrate: manifestBitrate,
                is_hdr: encodeAsHdr,
                is_fmp4: useFmp4,
                hdr_type: encodeAsHdr ? hdrType : null,
                hdr_codec: encodeAsHdr ? 'hevc' : null,
                audio_channels: audioChannels,
                audio_layout: audioLayout,
            },
            videoMeta: {
                duration,
                resolution: resolutionLabel,
                fps,
                codec,
                bitrate,
                audio_channels: audioChannels,
            },
        };
        fs.writeFileSync(path.join(hlsOutputDir, manifestJsonName), JSON.stringify(manifestPayload));
        try { fs.unlinkSync(localM3u8Path); } catch (_) { }

        const shardFiles = fs
            .readdirSync(hlsOutputDir)
            .filter(
                (f) =>
                    f === manifestJsonName ||
                    f === initFileName ||
                    f.startsWith(segmentPrefix)
            );
        await uploadBatchFilesAndCleanup(
            driveId,
            streamFolderId,
            hlsOutputDir,
            shardFiles,
            true,
            effectivePassLabel
        );
        await logger.log(
            `✅ อัปโหลด ${qualityName} Shard ${shardIdx + 1}/${shardCount} (${parsedShard.segments.length} ชิ้น, ${formatTime(parsedShard.totalDurationSec)} นาที) เรียบร้อย — รอขั้นตอนรวม Shard`,
            { level: 'success' }
        );
        return;
    }

    const passFiles = fs
        .readdirSync(hlsOutputDir)
        .filter(
            (f) =>
                f === `${qualityName}.m3u8` ||
                f === `init_${qualityName}.mp4` ||
                f.startsWith(`stream_${qualityName}_`)
        );

    await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir, passFiles, true, passLabel);

    const merged = await registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, [
        {
            name: qualityName,
            width,
            height,
            tier,
            bitrate: manifestBitrate,
            is_hdr: encodeAsHdr,
            is_fmp4: useFmp4 || Boolean(hevcCodec),
            ...(hevcCodec ? { hevc_codec: hevcCodec } : {}),
            hdr_type: encodeAsHdr ? hdrType : null,
            hdr_codec: encodeAsHdr ? 'hevc' : null,
            audio_channels: audioChannels,
            audio_layout: audioLayout,
        },
    ]);

    const readyNames = merged.map((q) => q.name).join(', ');
    await updateLaneProgress({
        lane,
        lanePct: lanePctEnd,
        status: 'READY',
        stageDetail: `⚡ พร้อมรับชม (${readyNames}) • กำลังหั่นความละเอียดอื่นขนานกัน...`,
        invalidateCache: true,
        extra: {
            onedrive_folder_id: streamFolderId,
            hls_folder_path: `/streams/${streamFolderName}`,
            master_playlist_path: masterPlaylistPath,
            duration,
            resolution: resolutionLabel,
            fps,
            codec,
            bitrate,
            audio_channels: audioChannels,
        },
    });
    await logger.log(`✅ อัปโหลด ${qualityName} และซิงก์ master.m3u8 เรียบร้อย (พร้อมแล้ว: ${readyNames})`, {
        level: 'success',
    });
}

async function publishDolbyVisionRendition({ driveId, streamFolderId, hlsOutputDir, rawFilePath, meta }) {
    if (!meta.dolbyVision?.supported) return;

    const name = `${meta.srcHeight}p_dolby_vision`;
    const playlist = `${name}.m3u8`;
    const label = `Dolby Vision 8.${meta.dolbyVision.compatibilityId}`;
    await updateLaneProgress({
        lane: 'fast_sd', lanePct: 98, status: 'READY',
        stageDetail: `กำลังเตรียม ${label} ที่ความละเอียดต้นฉบับ ${meta.srcWidth}×${meta.srcHeight}`,
    });
    const args = buildDolbyVisionHlsArgs(rawFilePath, playlist, {
        initSegmentName: `init_${name}.mp4`,
        segmentPattern: `stream_${name}_%03d.m4s`,
        audioArgs: buildAudioEncodeArgs(meta),
        dolbyVision: meta.dolbyVision,
    });
    await runFFmpeg(args, null, label, meta.duration, { cwd: hlsOutputDir });
    const verified = await validateDolbyVisionHls({
        playlistPath: path.join(hlsOutputDir, playlist), dolbyVision: meta.dolbyVision,
    });
    const fallback = await fs.promises.readFile(path.join(hlsOutputDir, '144p.m3u8'), 'utf8');
    const durations = [...fallback.matchAll(/^#EXTINF:([\d.]+),/gm)].map((match) => Number(match[1]));
    if (durations.length !== verified.segmentStarts.length) {
        throw new Error('Dolby Vision and SDR playlists have different segment counts');
    }
    let start = 0;
    for (const [index, duration] of durations.entries()) {
        if (Math.abs(start - verified.segmentStarts[index]) > 1 / meta.fps + 0.001) {
            throw new Error(`Dolby Vision and SDR segment ${index + 1} start at different times`);
        }
        start += duration;
    }
    await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir, verified.files, true, label);
    await registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, [{
        name, width: meta.srcWidth, height: meta.srcHeight, bitrate: verified.bandwidth,
        is_hdr: true, is_fmp4: true, hdr_type: verified.videoRange, hdr_codec: 'hevc',
        audio_channels: meta.audioChannels, audio_layout: meta.audioLayout,
        dolby_vision: {
            codecs: [verified.codecs, verified.audioCodec].filter(Boolean).join(','),
            supplementalCodecs: verified.supplementalCodecs, videoRange: verified.videoRange,
            averageBandwidth: verified.averageBandwidth, fps: meta.fps,
        },
    }]);
    await logger.log(`ตรวจข้อมูล Dolby Vision ใน HLS แล้ว เผยแพร่ ${label} ${meta.srcHeight}p เรียบร้อย`, { level: 'success' });
    await updateLaneProgress({
        lane: 'fast_sd', lanePct: 100, status: 'READY', stageDetail: `${label} ${meta.srcHeight}p พร้อมรับชม`, invalidateCache: true,
    });
}

async function publishAtmosAudio({ driveId, streamFolderId, hlsOutputDir, rawFilePath, meta }) {
    if (!meta.hasAtmos) return;
    const name = `${meta.srcHeight}p_atmos`;
    const playlist = `${name}.m3u8`;
    await updateLaneProgress({
        lane: 'fast_sd',
        lanePct: 98,
        status: 'READY',
        stageDetail: `กำลังเตรียม Dolby Atmos ที่ความละเอียดต้นฉบับ ${meta.srcWidth}×${meta.srcHeight}`,
    });
    await runFFmpeg([
        '-y', '-i', rawFilePath, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-tag:v', 'hvc1',
        '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
        '-hls_flags', 'independent_segments', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init_atmos.mp4',
        '-hls_segment_filename', 'atmos_%03d.m4s', playlist,
    ], null, 'Dolby Atmos', meta.duration, { cwd: hlsOutputDir });
    const init = await fs.promises.readFile(path.join(hlsOutputDir, 'init_atmos.mp4'));
    const videoCodec = formatHevcCodec(readHevcConfiguration(init));
    const box = init.indexOf('dec3', 4);
    if (box < 0 || box + 6 > init.length) throw new Error('Missing Dolby Digital Plus configuration');
    const boxStart = box - 4;
    const boxSize = init.readUInt32BE(boxStart);
    const end = boxStart + boxSize;
    if (boxSize < 10 || end > init.length) throw new Error('Invalid Dolby Digital Plus configuration box');
    let offset = box + 6;
    const independentStreams = (init[box + 5] & 7) + 1;
    for (let index = 0; index < independentStreams; index++) {
        if (offset + 3 > end) throw new Error('Truncated Dolby Digital Plus substream configuration');
        offset += init[offset + 2] & 0x1e ? 4 : 3;
    }
    const complexity = offset + 2 <= end ? init[offset + 1] : 0;
    if (offset + 2 > end || !(init[offset] & 1) || !complexity) {
        throw new Error('Packaged audio is missing Dolby Atmos JOC configuration');
    }
    const manifest = await fs.promises.readFile(path.join(hlsOutputDir, playlist), 'utf8');
    const segments = [...manifest.matchAll(/^#EXTINF:([\d.]+),\r?\n(atmos_\d+\.m4s)\r?$/gm)];
    if (!segments.length || !manifest.includes('#EXT-X-ENDLIST')) throw new Error('Incomplete Atmos playlist');
    let bandwidth = 0;
    for (const [, duration, name] of segments) {
        const { size } = await fs.promises.stat(path.join(hlsOutputDir, name));
        if (!size || !(Number(duration) > 0)) throw new Error('Invalid Atmos segment');
        bandwidth = Math.max(bandwidth, Math.ceil(size * 8 / Number(duration)));
    }
    await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir,
        ['init_atmos.mp4', ...segments.map((segment) => segment[2]), playlist], true, 'Dolby Atmos');
    await registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, [
        {
            name, width: meta.srcWidth, height: meta.srcHeight, bitrate: bandwidth, is_fmp4: true,
            is_hdr: meta.isHdr, hdr_type: meta.hdrType, audio_channels: meta.audioChannels, audio_layout: meta.audioLayout,
            atmos_audio: { complexity, fps: meta.fps, videoCodec },
        },
    ]);
    await logger.log('Dolby Atmos พร้อมรับชมบนอุปกรณ์ที่รองรับ', { level: 'success' });
    await updateLaneProgress({
        lane: 'fast_sd',
        lanePct: 100,
        status: 'READY',
        stageDetail: `Dolby Atmos ${meta.srcHeight}p พร้อมรับชม`,
        invalidateCache: true,
    });
}

/** Lane 1 publishes SD video and optional source audio and video renditions. */
async function prepareSdPreview({ rawFilePath, hlsOutputDir, meta }) {
    const { duration, srcWidth, srcHeight } = meta;
    const sdToneMapChain = meta.isHdr ? ',' + buildHdrToSdrToneMapChain(meta) : '';
    // Best-effort Hover Preview Reel (preview.mp4: 8-12 real moving highlight clips across 6% -> 92%)
    try {
        const previewPath = path.join(hlsOutputDir, PREVIEW_FILE_NAME);
        const previewInfo = await generateHoverPreviewReel({
            rawFilePath,
            outputPath: previewPath,
            duration,
            srcWidth,
            srcHeight,
            sdToneMapChain,
        });
        if (previewInfo) {
            const kb = (previewInfo.bytes / 1024).toFixed(0);
            await logger.log(
                `🎞️ สร้าง Hover Preview Reel (${PREVIEW_FILE_NAME}) สำเร็จ: ${previewInfo.clipCount} ช่วง × ${previewInfo.clipDurationSec}s = ${previewInfo.totalDurationSec}s (${previewInfo.width}×${previewInfo.height} • ${kb} KB ใน ${previewInfo.elapsedSec}s)`,
                { level: 'success', toDb: true }
            );
        }
    } catch (previewErr) {
        await logger.log(`⚠️ สร้าง ${PREVIEW_FILE_NAME} ไม่สำเร็จ (ข้ามได้ไม่กระทบ HLS): ${previewErr.message}`, { level: 'warn', toDb: false });
    }
}

async function finishSdExtras({ driveId, streamFolderId, streamFolderName, masterPlaylistPath, rawFilePath, hlsOutputDir, meta }) {
    const { srcWidth, srcHeight, isHdr, audioChannels, audioLayout } = meta;
    const hasSourceRendition = Boolean(meta.dolbyVision?.supported || meta.hasAtmos);
    const afterAudio = hasSourceRendition ? 'กำลังเตรียม Dolby' : 'Lane 1 เสร็จสมบูรณ์';
    const size144 = getRenditionDimensions(srcWidth, srcHeight, 144);
    const plan144 = getRenditionBitratePlan({ width: srcWidth, height: srcHeight, sourceVideoBitrateBps: meta.videoBitrate ?? meta.bitrate }, 144);
    // SMART HI-RES LOSSLESS AUDIO EXPORT (Runs after SD passes so 144p instant READY is never delayed!)
    if (meta.hiResEligible) {
        const hiResInfo = await exportAndUploadHiResAudio({
            driveId,
            streamFolderId,
            hlsOutputDir,
            rawFilePath,
            meta,
        });
        if (hiResInfo) {
            const mergedWithHiRes = await registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, [
                {
                    name: '144p',
                    ...size144,
                    tier: 144,
                    bitrate: plan144.manifestBitrate,
                    is_hdr: false,
                    is_fmp4: isHdr,
                    hdr_type: null,
                    audio_channels: audioChannels,
                    audio_layout: audioLayout,
                    hires_audio: hiResInfo,
                },
            ]);
            const readyNames = mergedWithHiRes.map((q) => q.name).join(', ');
            await updateLaneProgress({
                lane: 'fast_sd',
                lanePct: hasSourceRendition ? 97 : 100,
                status: 'READY',
                stageDetail: `⚡ พร้อมรับชม (${readyNames}) + 🎧 Hi-Res ${hiResInfo.format.toUpperCase()} • ${afterAudio}`,
                invalidateCache: true,
            });
        } else {
            await updateLaneProgress({
                lane: 'fast_sd',
                lanePct: hasSourceRendition ? 97 : 100,
                status: 'READY',
                stageDetail: `⚡ พร้อมรับชม • ${afterAudio}`,
            });
        }
    }
    await publishDolbyVisionRendition({ driveId, streamFolderId, hlsOutputDir, rawFilePath, meta });
    await publishAtmosAudio({ driveId, streamFolderId, hlsOutputDir, rawFilePath, meta });
}

async function runSdSlice(ctx, shard) {
    const { meta, rawFilePath, hlsOutputDir, driveId, streamFolderId } = ctx;
    const plan = sdSliceArgs({
        input: rawFilePath, meta, shard, group: SD_GROUP, audio: buildAudioEncodeArgs(meta),
        keyframes: buildHlsKeyframeArgs(meta, true),
        toneMap: meta.isHdr ? ',' + buildHdrToSdrToneMapChain(meta) : '',
    });
    const label = 'SD + Storyboard ' + shard.label;
    await logger.log(label + ' • ' + formatTime(shard.startSec) + '–' + formatTime(shard.startSec + plan.seconds));
    let lastUpdate = 0;
    const completed = Number(process.env.SD_COMPLETED || 0);
    await runFFmpeg(plan.args, sec => {
        if (Date.now() - lastUpdate < 15000) return;
        lastUpdate = Date.now();
        const fraction = Math.min(1, sec / plan.seconds);
        updateLaneProgress({
            lane: 'fast_sd', slicePct: fraction * 100, lanePct: 15 + Math.floor(80 * (completed + fraction) / shard.count),
            status: 'TRANSCODING', stageDetail: label + ' • ช่วงนี้ ' + Math.floor(fraction * 100) + '%',
        }).catch(error => console.warn(error.message));
    }, label, plan.seconds, { cwd: hlsOutputDir });
    const files = stageSdSlice(hlsOutputDir, plan, shard, meta, TRANSCODE_RUN_ID);
    if (shard.index === 0 && SD_GROUP !== 'standard') {
        await prepareSdPreview(ctx);
        if (fs.existsSync(path.join(hlsOutputDir, PREVIEW_FILE_NAME))) files.push(PREVIEW_FILE_NAME);
    }
    await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir, files, true, label);
}

async function runLaneFastSd({
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    rawFilePath,
    hlsOutputDir,
    meta,
    runnerSpecs,
    shard = null,
}) {
    const {
        srcWidth,
        srcHeight,
        duration,
        fps,
        codec,
        bitrate,
        resolutionLabel,
        isHdr,
        hdrType,
        hdrColorTrc,
        hasAudio,
        audioChannels,
        audioLayout,
    } = meta;
    const audioArgs = buildAudioEncodeArgs(meta);
    const hasDolbyVision = Boolean(meta.dolbyVision?.supported);
    const hasAtmos = Boolean(meta.hasAtmos);
    const hasSourceRendition = hasDolbyVision || hasAtmos;
    const afterAudio = hasDolbyVision ? 'กำลังเตรียม Dolby Vision' : hasAtmos ? 'กำลังเตรียม Dolby Atmos' : 'Lane 1 เสร็จสมบูรณ์';
    const afterSd = meta.hiResEligible ? `กำลังสกัดเสียง Hi-Res Lossless (${meta.hiResFormat?.toUpperCase()})` : afterAudio;
    const sdProgress = meta.hiResEligible || hasSourceRendition ? 96 : 100;
    if (meta.dolbyVision && !hasDolbyVision) {
        await logger.log(`พบ Dolby Vision Profile ${meta.dolbyVision.profile} (compatibility ID ${meta.dolbyVision.compatibilityId}) ข้ามแทร็ก Dolby Vision เนื่องจากต้องใช้ HEVC Profile 8.1 (PQ) หรือ 8.4 (HLG) แบบชั้นเดียวที่มี RPU`, { level: 'warn' });
    }
    const mapAudioArgs = hasAudio ? ['-map', '0:a?'] : [];
    const posterPath = path.join(hlsOutputDir, 'poster.jpg');
    const thumbnailUrl = `/streams/${streamFolderName}/poster.jpg`;
    const seekTime = duration > 3 ? '00:00:03' : '00:00:01';

    const existingThumbRows = await (versionNum
        ? sql`SELECT thumbnail_url FROM video_versions WHERE id = ${versionNum} AND video_id = ${vidNum} LIMIT 1;`.catch(() => [])
        : sql`SELECT thumbnail_url FROM videos WHERE id = ${vidNum} LIMIT 1;`.catch(() => []));

    const existingThumbnailUrl = (existingThumbRows?.[0]?.thumbnail_url || '').trim();
    const dataImageMatch = existingThumbnailUrl.match(/^data:image\/(?:jpe?g|png|webp|gif|avif);base64,(.+)$/i);
    let shouldSetThumbUrl = false;

    if (dataImageMatch) {
        await fs.promises.writeFile(posterPath, Buffer.from(dataImageMatch[1], 'base64'));
    } else if (!existingThumbnailUrl) {
        shouldSetThumbUrl = true;
        const rawPosterPath = path.join(hlsOutputDir, 'poster_raw.jpg');
        const posterVf = isHdr
            ? `scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,${buildHdrToSdrToneMapChain(meta)},format=yuvj420p`
            : 'format=yuvj420p';
        try {
            await runFFmpeg([
                '-y', '-threads', '0', '-ss', seekTime, '-i', rawFilePath,
                '-vf', posterVf,
                '-vframes', '1', '-update', '1', '-q:v', '2', rawPosterPath,
            ]);
            const posterDims = await new Promise((resolve) => {
                const p = spawn('ffprobe', [
                    '-v', 'error', '-select_streams', 'v:0',
                    '-show_entries', 'stream=width,height', '-of', 'json', rawPosterPath,
                ]);
                let sOut = '';
                p.stdout.on('data', (d) => { sOut += d.toString(); });
                p.on('close', () => {
                    try {
                        const st = (JSON.parse(sOut).streams || [])[0] || {};
                        resolve({ w: Number(st.width || 0), h: Number(st.height || 0) });
                    } catch {
                        resolve({ w: 0, h: 0 });
                    }
                });
                p.on('error', () => resolve({ w: 0, h: 0 }));
            });
            if (posterDims.w > 0 && posterDims.h > 0 && posterDims.w < posterDims.h) {
                const portraitFilter =
                    '[0:v]scale=960:540:force_original_aspect_ratio=increase,crop=960:540,setsar=1,gblur=sigma=40,eq=brightness=-0.20:saturation=0.85[bg];' +
                    '[0:v]scale=960:540:force_original_aspect_ratio=decrease,setsar=1[fg];' +
                    '[bg][fg]overlay=(W-w)/2:(H-h)/2';
                await runFFmpeg([
                    '-y', '-i', rawPosterPath,
                    '-filter_complex', portraitFilter,
                    '-frames:v', '1', '-update', '1', '-q:v', '2', posterPath,
                ]);
            } else {
                await fs.promises.rename(rawPosterPath, posterPath);
            }
        } finally {
            if (fs.existsSync(rawPosterPath)) {
                try { fs.unlinkSync(rawPosterPath); } catch (_) { }
            }
        }
    }

    const shouldPromotePosterUrl = shouldSetThumbUrl || Boolean(dataImageMatch);
    console.log('⬆️ Syncing poster.jpg & video metadata...');
    const uploadPosterPromise = fs.existsSync(posterPath)
        ? uploadFileToOneDrive(driveId, streamFolderId, 'poster.jpg', posterPath)
        : Promise.resolve();

    await Promise.all([
        uploadPosterPromise,
        updateLaneProgress({
            lane: 'fast_sd',
            lanePct: 15,
            status: 'PROCESSING',
            stageDetail: `วิเคราะห์สเปกสำเร็จ: ${srcWidth}x${srcHeight} (${resolutionLabel}), ${duration}s, ${fps}fps • เริ่มหั่นตามคิว`,
            invalidateCache: shouldPromotePosterUrl,
            extra: {
                duration,
                resolution: resolutionLabel,
                fps,
                codec,
                bitrate,
                audio_channels: audioChannels,
                thumbnail_url: shouldPromotePosterUrl ? thumbnailUrl : null,
                onedrive_folder_id: streamFolderId,
                hls_folder_path: `/streams/${streamFolderName}`,
                runner_specs: runnerSpecs,
            },
        }),
    ]);

    if (shard) {
        return runSdSlice({ meta, rawFilePath, hlsOutputDir, driveId, streamFolderId }, shard);
    }

    // PASS 1: Single-Pass (144p H.264 SDR + Two-Tier Storyboards SD & HD Simultaneously!)
    // On HDR sources, 144p/360p/480p/720p are Hable tone-mapped H.264 SDR in fMP4 so 144p unlocks in ~30s and SDR displays have zero lag!
    const sdToneMapChain = isHdr ? `,${buildHdrToSdrToneMapChain(meta)}` : '';
    const sdColorArgs = isHdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'] : [];
    const buildSdHlsOutputArgs = (qName) =>
        isHdr
            ? [
                '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
                '-hls_flags', 'independent_segments', '-hls_segment_type', 'fmp4',
                '-hls_fmp4_init_filename', `init_${qName}.mp4`,
                '-hls_segment_filename', `stream_${qName}_%03d.m4s`,
                `${qName}.m3u8`,
            ]
            : [
                '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
                '-hls_flags', 'independent_segments', '-hls_segment_type', 'mpegts',
                '-hls_segment_filename', `stream_${qName}_%03d.ts`,
                `${qName}.m3u8`,
            ];

    const expectedStoryboardFrames = duration > 0 ? Math.max(1, Math.ceil(duration / 5)) : 0;
    const expectedSdSheets = expectedStoryboardFrames > 0 ? Math.max(1, Math.ceil(expectedStoryboardFrames / 100)) : 0;
    const expectedHdSheets = expectedStoryboardFrames > 0 ? Math.max(1, Math.ceil(expectedStoryboardFrames / 25)) : 0;
    const storyboardPlanLabel = expectedStoryboardFrames > 0
        ? ` (ทั้งหมด ${expectedStoryboardFrames.toLocaleString('en-US')} ภาพ • SD ${expectedSdSheets} แผ่น / HD ${expectedHdSheets} แผ่น)`
        : '';

    await logger.log(
        isHdr
            ? `⚡ Pass 1: กำลังหั่น HLS 144p SDR (H.264 fMP4 + Hable Tone-Map ปลดล็อกไว) + Storyboard SD/HD${storyboardPlanLabel}...`
            : `⚡ Pass 1: กำลังหั่น HLS 144p + Storyboard SD/HD${storyboardPlanLabel} (Ultra-fast unlock)...`
    );
    let lastProgressUpdate = 0;
    let progressInFlight = false;
    let hasStoryboard = false;
    const sourceVideoBitrateBps = Number(meta.videoBitrate ?? bitrate) || 0;
    const size144 = getRenditionDimensions(srcWidth, srcHeight, 144);
    const plan144 = getRenditionBitratePlan(
        { width: srcWidth, height: srcHeight, sourceVideoBitrateBps },
        144
    );
    const scale144 = `scale=w=${size144.width}:h=${size144.height}${sdToneMapChain},format=yuv420p`;
    const sdTiers = getSdRenditionTiers(srcWidth, srcHeight);
    const pass1Profile = getSdEncodeProfile(srcWidth, srcHeight, { isPass1: true });
    const pass1X264Args = pass1Profile.x264Params ? ['-x264-params', pass1Profile.x264Params] : [];
    const sdPassProfile = getSdEncodeProfile(srcWidth, srcHeight, { isPass1: false });
    const sdPassX264Args = sdPassProfile.x264Params ? ['-x264-params', sdPassProfile.x264Params] : [];
    const buildSdRateControlArgs = (profile, plan) => (
        Number.isFinite(profile.crf)
            ? ['-crf', String(profile.crf), '-maxrate', `${plan.maxrateK}k`, '-bufsize', `${plan.bufsizeK}k`]
            : ['-b:v', `${plan.bitrateK}k`, '-maxrate', `${plan.maxrateK}k`, '-bufsize', `${plan.bufsizeK}k`]
    );

    const pass1CombinedArgs = [
        '-y', '-threads', '0',
        '-i', rawFilePath,
        '-filter_complex',
        '[0:v]split=3[v144][vsd][vhd];' +
        `[v144]${scale144}[out144];` +
        `[vsd]fps=1/5,scale=160:90${sdToneMapChain},format=yuvj420p,tile=10x10[outsd];` +
        `[vhd]fps=1/5,scale=320:180${sdToneMapChain},format=yuvj420p,tile=5x5[outhd]`,
        // Output 1: 144p HLS (H.264 ultra-fast unlock — fMP4 when HDR source, MPEG-TS when SDR source)
        '-map', '[out144]', ...mapAudioArgs,
        '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264', '-preset', pass1Profile.preset,
        '-profile:v', 'high', '-level', plan144.level,
        ...buildHlsKeyframeArgs(meta, true),
        ...pass1X264Args,
        ...buildSdRateControlArgs(pass1Profile, plan144),
        ...sdColorArgs,
        ...audioArgs,
        ...buildSdHlsOutputArgs('144p'),
        // Output 2: SD Storyboard Sprites
        '-map', '[outsd]', '-q:v', '3', 'sprite_sd_%03d.jpg',
        // Output 3: HD Storyboard Sprites
        '-map', '[outhd]', '-q:v', '2', 'sprite_hd_%03d.jpg',
    ];

    const pass1FallbackArgs = [
        '-y', '-threads', '0', '-i', rawFilePath,
        '-vf', scale144,
        '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264', '-preset', pass1Profile.preset,
        '-profile:v', 'high', '-level', plan144.level,
        ...buildHlsKeyframeArgs(meta, true),
        ...pass1X264Args,
        ...buildSdRateControlArgs(pass1Profile, plan144),
        ...sdColorArgs,
        ...audioArgs,
        ...buildSdHlsOutputArgs('144p'),
    ];

    try {
        await runFFmpeg(
            pass1CombinedArgs,
            (sec) => {
                if (!progressInFlight && Date.now() - lastProgressUpdate > 4000 && duration > 0) {
                    lastProgressUpdate = Date.now();
                    progressInFlight = true;
                    const pct = Math.min(99, Math.round((sec / duration) * 100));
                    const doneFrames = expectedStoryboardFrames > 0
                        ? Math.min(expectedStoryboardFrames, Math.floor(sec / 5))
                        : 0;
                    const frameProgressText = expectedStoryboardFrames > 0
                        ? ` • ภาพ Storyboard ${doneFrames.toLocaleString('en-US')}/${expectedStoryboardFrames.toLocaleString('en-US')} ภาพ`
                        : '';
                    updateLaneProgress({
                        lane: 'fast_sd',
                        lanePct: Math.min(43, 15 + Math.round(pct * 0.28)),
                        status: 'TRANSCODING',
                        stageDetail: `กำลังหั่น 144p${isHdr ? ' HDR' : ''} + Storyboard (เร็วสุด): ${pct}% (${formatTime(sec)} / ${formatTime(duration)}${frameProgressText})`,
                    }).finally(() => {
                        progressInFlight = false;
                    });
                }
            },
            'Pass 1: 144p + Storyboard',
            duration,
            { cwd: hlsOutputDir }
        );
        hasStoryboard = true;
    } catch (combinedErr) {
        await logger.log(`⚠️ Combined pass fallback -> หั่น 144p เดี่ยว: ${combinedErr.message}`, { level: 'warn' });
        await runFFmpeg(
            pass1FallbackArgs,
            null,
            'Pass 1 Fallback: 144p',
            duration,
            { cwd: hlsOutputDir }
        );
    }

    if (hasStoryboard) {
        const vttSD = generateWebVTT({ duration, interval: 5, cols: 10, rows: 10, width: 160, height: 90, prefix: 'sprite_sd_' });
        const vttHD = generateWebVTT({ duration, interval: 5, cols: 5, rows: 5, width: 320, height: 180, prefix: 'sprite_hd_' });
        const vttStd = generateWebVTT({ duration, interval: 5, cols: 10, rows: 10, width: 160, height: 90, prefix: 'sprite_' });
        fs.writeFileSync(path.join(hlsOutputDir, 'thumbnails_sd.vtt'), vttSD);
        fs.writeFileSync(path.join(hlsOutputDir, 'thumbnails_hd.vtt'), vttHD);
        fs.writeFileSync(path.join(hlsOutputDir, 'thumbnails.vtt'), vttStd);

        const sdSprites = fs.readdirSync(hlsOutputDir).filter((f) => f.startsWith('sprite_sd_'));
        const hdSprites = fs.readdirSync(hlsOutputDir).filter((f) => f.startsWith('sprite_hd_'));
        for (const f of sdSprites) {
            const stdName = f.replace('sprite_sd_', 'sprite_');
            fs.copyFileSync(path.join(hlsOutputDir, f), path.join(hlsOutputDir, stdName));
        }
        await logger.log(
            `🖼️ สร้างภาพ Storyboard ครบทั้งหมด ${expectedStoryboardFrames.toLocaleString('en-US')}/${expectedStoryboardFrames.toLocaleString('en-US')} ภาพ (SD ${sdSprites.length} แผ่น • HD ${hdSprites.length} แผ่น)`,
            { level: 'success', toDb: true }
        );
    }

    await prepareSdPreview({ rawFilePath, hlsOutputDir, meta });

    const pass1Files = fs.readdirSync(hlsOutputDir).filter(
        (f) => f !== 'master.m3u8' && (f.includes('144p') || f.includes('thumbnails') || f.startsWith('sprite_') || f === PREVIEW_FILE_NAME)
    );
    await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir, pass1Files, true, 'Pass 1 (144p)');

    const mergedAfter144 = await registerQualitiesAndPublishMaster(driveId, streamFolderId, hlsOutputDir, [
        {
            name: '144p',
            ...size144,
            tier: 144,
            bitrate: plan144.manifestBitrate,
            is_hdr: false,
            is_fmp4: isHdr,
            hdr_type: null,
            audio_channels: audioChannels,
            audio_layout: audioLayout,
        },
    ]);
    const readyAfter144Text = mergedAfter144.map((q) => q.name).join(', ');

    await logger.log(`🎉 144p + Storyboard พร้อมเล่นแล้ว! (พร้อมแล้ว: ${readyAfter144Text})`, { level: 'success' });
    await updateLaneProgress({
        lane: 'fast_sd',
        lanePct: 45,
        status: 'READY',
        stageDetail: `⚡ พร้อมรับชมทันที (${readyAfter144Text}) • กำลังประมวลผลในพื้นหลัง...`,
        invalidateCache: true,
        extra: {
            onedrive_folder_id: streamFolderId,
            hls_folder_path: `/streams/${streamFolderName}`,
            master_playlist_path: masterPlaylistPath,
            storyboard_vtt_path: hasStoryboard ? `/streams/${streamFolderName}/thumbnails.vtt` : null,
            duration,
            resolution: resolutionLabel,
            fps,
            codec,
            bitrate,
            audio_channels: audioChannels,
            thumbnail_url: shouldPromotePosterUrl ? thumbnailUrl : null,
        },
    });

    // PASS 2/3 COMBINED: SD Renditions (240p/360p/480p for <=720p sources; 360p+480p for >=1080p sources) in a SINGLE Decode Pass
    if (sdTiers.length > 0) {
        const sdSharpenChain = sdPassProfile.sharpenFilter ? `,${sdPassProfile.sharpenFilter}` : '';
        const sdSpecs = sdTiers.map((tier) => {
            const dimensions = getRenditionDimensions(srcWidth, srcHeight, tier);
            const plan = getRenditionBitratePlan(
                { width: srcWidth, height: srcHeight, sourceVideoBitrateBps },
                tier
            );
            return {
                tier,
                name: `${tier}p`,
                dimensions,
                plan,
                scaleFilter: `scale=w=${dimensions.width}:h=${dimensions.height}:flags=lanczos${sdToneMapChain},format=yuv420p${sdSharpenChain}`,
            };
        });
        const sdLabelPlus = sdSpecs.map((s) => s.name).join(' + ');
        const sdLabelAmp = sdSpecs.map((s) => s.name).join(' & ');
        const sdBitrateSummary = sdSpecs.map((s) => `${s.name}:${s.plan.bitrateK}k`).join(', ');
        const presetTag = sdPassProfile.isMaxSharpness
            ? `preset ${sdPassProfile.preset} + CRF ${sdPassProfile.crf} + ${sdPassProfile.x264Params}${sdPassProfile.sharpenFilter ? ` + ${sdPassProfile.sharpenFilter}` : ''}`
            : `preset ${sdPassProfile.preset}`;
        const scaledNote = sdSpecs.some((s) => s.plan.scaledFromSource)
            ? ` (${presetTag} • ต้นฉบับ×2 → ${sdBitrateSummary})`
            : ` (${presetTag} • ${sdBitrateSummary})`;

        if (sdSpecs.length === 1) {
            const [onlySpec] = sdSpecs;
            await logger.log(
                `⚡ Pass 2: กำลังหั่น ${onlySpec.name}${isHdr ? ' SDR (H.264 fMP4 + Hable Tone-Map)' : ' SD'}${scaledNote}...`
            );
            const pass2OnlyArgs = [
                '-y', '-threads', '0', '-i', rawFilePath,
                '-vf', onlySpec.scaleFilter,
                '-sws_flags', 'lanczos',
                '-pix_fmt', 'yuv420p',
                '-c:v', 'libx264', '-preset', sdPassProfile.preset,
                '-profile:v', 'high', '-level', onlySpec.plan.level,
                ...buildHlsKeyframeArgs(meta, true),
                ...sdPassX264Args,
                ...buildSdRateControlArgs(sdPassProfile, onlySpec.plan),
                ...sdColorArgs,
                ...audioArgs,
                ...buildSdHlsOutputArgs(onlySpec.name),
            ];
            await runFFmpeg(
                pass2OnlyArgs,
                null,
                `Pass 2: ${onlySpec.name}`,
                duration,
                { cwd: hlsOutputDir }
            );
        } else {
            await logger.log(
                isHdr
                    ? `⚡ Pass 2/3: กำลังหั่น ${sdLabelPlus} SDR (H.264 fMP4 + Hable Tone-Map) พร้อมกัน${scaledNote}...`
                    : `⚡ Pass 2/3: กำลังหั่น ${sdLabelPlus} SD พร้อมกัน${scaledNote}...`
            );
            const splitInputs = sdSpecs.map((s) => `[v${s.tier}]`).join('');
            const scaleStages = sdSpecs
                .map((s) => `[v${s.tier}]${s.scaleFilter}[out${s.tier}]`)
                .join(';');
            const filterComplex = `[0:v]split=${sdSpecs.length}${splitInputs};${scaleStages}`;

            const outputArgs = sdSpecs.flatMap((s) => [
                '-map', `[out${s.tier}]`, ...mapAudioArgs,
                '-pix_fmt', 'yuv420p',
                '-c:v', 'libx264', '-preset', sdPassProfile.preset,
                '-profile:v', 'high', '-level', s.plan.level,
                ...buildHlsKeyframeArgs(meta, true),
                ...sdPassX264Args,
                ...buildSdRateControlArgs(sdPassProfile, s.plan),
                ...sdColorArgs,
                ...audioArgs,
                ...buildSdHlsOutputArgs(s.name),
            ]);

            const pass23Args = [
                '-y', '-threads', '0',
                '-i', rawFilePath,
                '-filter_complex', filterComplex,
                '-sws_flags', 'lanczos',
                ...outputArgs,
            ];

            await runFFmpeg(
                pass23Args,
                (sec) => {
                    if (!progressInFlight && Date.now() - lastProgressUpdate > 4000 && duration > 0) {
                        lastProgressUpdate = Date.now();
                        progressInFlight = true;
                        const pct = Math.min(99, Math.round((sec / duration) * 100));
                        updateLaneProgress({
                            lane: 'fast_sd',
                            lanePct: Math.min(98, 45 + Math.round(pct * 0.53)),
                            status: 'READY',
                            stageDetail: `⚡ เปิดดูได้แล้ว • กำลังหั่น ${sdLabelAmp}${isHdr ? ' [SDR Tone-Map]' : ' SD'}: ${pct}% (${formatTime(sec)} / ${formatTime(duration)} นาที)`,
                        }).finally(() => {
                            progressInFlight = false;
                        });
                    }
                },
                `Pass 2/3: ${sdLabelPlus}`,
                duration,
                { cwd: hlsOutputDir }
            );
        }

        const sdFiles = fs.readdirSync(hlsOutputDir).filter(
            (f) => f !== 'master.m3u8' && sdSpecs.some((s) => f.includes(s.name))
        );
        await uploadBatchFilesAndCleanup(driveId, streamFolderId, hlsOutputDir, sdFiles, true, sdLabelAmp);

        const merged = await registerQualitiesAndPublishMaster(
            driveId,
            streamFolderId,
            hlsOutputDir,
            sdSpecs.map((s) => ({
                name: s.name,
                ...s.dimensions,
                tier: s.tier,
                bitrate: s.plan.manifestBitrate,
                is_hdr: false,
                is_fmp4: isHdr,
                hdr_type: null,
                audio_channels: audioChannels,
                audio_layout: audioLayout,
            }))
        );
        const readyNames = merged.map((q) => q.name).join(', ');
        await updateLaneProgress({
            lane: 'fast_sd',
            lanePct: sdProgress,
            status: 'READY',
            stageDetail: `⚡ พร้อมรับชม (${readyNames}) • ${afterSd}`,
            invalidateCache: true,
        });
        await logger.log(`✅ อัปโหลด ${sdLabelPlus} และซิงก์ master.m3u8 เรียบร้อย (พร้อมแล้ว: ${readyNames})`, {
            level: 'success',
        });
    } else if (!meta.hiResEligible && !hasSourceRendition) {
        await updateLaneProgress({
            lane: 'fast_sd',
            lanePct: 100,
            status: 'READY',
            stageDetail: `⚡ พร้อมรับชม (${readyAfter144Text}) • Lane 1 (SD) เสร็จสมบูรณ์`,
        });
    }

    await finishSdExtras({ driveId, streamFolderId, streamFolderName, masterPlaylistPath, rawFilePath, hlsOutputDir, meta });
}

/**
 * LANE 2 (`hd`): Dedicated 720p HD Runner (Pass 4)
 */
async function runLaneHd({
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    rawFilePath,
    hlsOutputDir,
    meta,
}) {
    const tier = LANE_TIERS.hd;

    if (!supportsRendition(meta.srcWidth, meta.srcHeight, tier)) {
        await logger.log(`⏭️ ข้าม Lane 2 (720p HD) เนื่องจากต้นฉบับ ${meta.srcWidth}x${meta.srcHeight} ต่ำกว่า 720p`);
        await updateLaneProgress({
            lane: 'hd',
            lanePct: 100,
            status: 'PROCESSING',
            stageDetail: null,
        });
        return;
    }

    const sourceVideoBitrateBps = Number(meta.videoBitrate ?? meta.bitrate) || 0;
    const plan720 = getRenditionBitratePlan(
        { width: meta.srcWidth, height: meta.srcHeight, sourceVideoBitrateBps },
        tier
    );

    await runDualRangeLanePass({
        lane: 'hd',
        shard: typeof ACTIVE_SHARD !== 'undefined' && TRANSCODE_LANE === 'hd' ? ACTIVE_SHARD : null,
        passLabel: 'Pass 4: 720p HD',
        qualityName: '720p',
        tier,
        level: plan720.level,
        bitrateK: plan720.bitrateK,
        maxrateK: plan720.maxrateK,
        bufsizeK: plan720.bufsizeK,
        manifestBitrate: plan720.manifestBitrate,
        rawFilePath,
        hlsOutputDir,
        driveId,
        streamFolderId,
        streamFolderName,
        masterPlaylistPath,
        meta,
        stagePrefix: plan720.scaledFromSource
            ? `⚡ กำลังหั่น 720p HD (ต้นฉบับ×2 • ${plan720.bitrateK}k)`
            : '⚡ กำลังหั่น 720p HD (คมชัด)',
    });
}

/**
 * Dual-Range Lane Helper:
 * - SDR source: encodes 1 pass (H.264 SDR) from 10% -> 100%.
 * - HDR source: encodes Pass A (H.264 SDR Tone-Map, 10% -> 45%) for instant universal playback at full resolution,
 *   then Pass B (HEVC 10-bit hvc1 HDR10, 45% -> 100%) so every high-res tier has BOTH SDR & HDR codecs!
 */
async function runDualRangeLanePass(params) {
    if (!params.meta.isHdr) {
        await runHighQualityPass({
            ...params,
            forceMode: 'sdr',
            lanePctStart: 10,
            lanePctEnd: 100,
        });
        return;
    }

    // Pass A: Universal SDR H.264 (fast unlock for PC/SDR/non-HEVC browsers)
    await runHighQualityPass({
        ...params,
        passLabel: `${params.passLabel} [SDR]`,
        forceMode: 'sdr',
        lanePctStart: 10,
        lanePctEnd: 45,
    });

    // Pass B: True HDR10 HEVC 10-bit (hvc1 Main10)
    await runHighQualityPass({
        ...params,
        qualityName: `${params.qualityName}_hdr`,
        passLabel: `${params.passLabel} [HDR10]`,
        forceMode: 'hdr',
        lanePctStart: 45,
        lanePctEnd: 100,
    });
}

/**
 * LANE 3 (`fhd`): 1080p Full HD (Pass 5 — SDR + HDR10 on HDR sources)
 */
async function runLaneFhd({
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    rawFilePath,
    hlsOutputDir,
    meta,
}) {
    const tier = LANE_TIERS.fhd;

    if (!supportsRendition(meta.srcWidth, meta.srcHeight, tier)) {
        await logger.log(`⏭️ ข้าม Lane 3 (1080p FHD) เนื่องจากต้นฉบับ ${meta.srcWidth}x${meta.srcHeight} ต่ำกว่า 1080p`);
        await updateLaneProgress({
            lane: 'fhd',
            lanePct: 100,
            status: 'PROCESSING',
            stageDetail: null,
        });
        return;
    }

    const shard = typeof ACTIVE_SHARD !== 'undefined' && TRANSCODE_LANE === 'fhd' ? ACTIVE_SHARD : null;
    await runDualRangeLanePass({
        lane: 'fhd',
        passLabel: 'Pass 5: 1080p Full HD',
        qualityName: '1080p',
        tier,
        level: '4.2',
        bitrateK: 8500,
        maxrateK: 11000,
        bufsizeK: 16000,
        manifestBitrate: 8500000,
        rawFilePath,
        hlsOutputDir,
        driveId,
        streamFolderId,
        streamFolderName,
        masterPlaylistPath,
        meta,
        stagePrefix: '⚡ กำลังหั่น 1080p Full HD (คมชัด)',
        shard,
    });
}

/**
 * LANE 4 (`qhd`): Dedicated 1440p 2K Runner (Pass 6 — SDR + HDR10 on HDR sources)
 */
async function runLaneQhd({
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    rawFilePath,
    hlsOutputDir,
    meta,
}) {
    const tier = LANE_TIERS.qhd;

    if (!supportsRendition(meta.srcWidth, meta.srcHeight, tier)) {
        await logger.log(`⏭️ ข้าม Lane 4 (1440p 2K) เนื่องจากต้นฉบับ ${meta.srcWidth}x${meta.srcHeight} ต่ำกว่า 1440p`);
        await updateLaneProgress({
            lane: 'qhd',
            lanePct: 100,
            status: 'PROCESSING',
            stageDetail: null,
        });
        return;
    }

    const shard = typeof ACTIVE_SHARD !== 'undefined' && TRANSCODE_LANE === 'qhd' ? ACTIVE_SHARD : null;
    await runDualRangeLanePass({
        lane: 'qhd',
        passLabel: 'Pass 6: 1440p 2K',
        qualityName: '1440p',
        tier,
        level: '5.1',
        bitrateK: 12000,
        maxrateK: 16000,
        bufsizeK: 24000,
        manifestBitrate: 12000000,
        rawFilePath,
        hlsOutputDir,
        driveId,
        streamFolderId,
        streamFolderName,
        masterPlaylistPath,
        meta,
        stagePrefix: '⚡ กำลังหั่น 2K Quad HD (1440p)',
        shard,
    });
}

/**
 * LANE 5 (`uhd`): Dedicated 2160p 4K UHD Runner (Pass 7 — SDR + HDR10 on HDR sources)
 */
async function runLaneUhd({
    driveId,
    streamFolderId,
    streamFolderName,
    masterPlaylistPath,
    rawFilePath,
    hlsOutputDir,
    meta,
}) {
    const tier = LANE_TIERS.uhd;

    if (!supportsRendition(meta.srcWidth, meta.srcHeight, tier)) {
        await logger.log(`⏭️ ข้าม Lane 5 (2160p 4K) เนื่องจากต้นฉบับ ${meta.srcWidth}x${meta.srcHeight} ต่ำกว่า 2160p`);
        await updateLaneProgress({
            lane: 'uhd',
            lanePct: 100,
            status: 'PROCESSING',
            stageDetail: null,
        });
        return;
    }

    const shard = typeof ACTIVE_SHARD !== 'undefined' && TRANSCODE_LANE === 'uhd' ? ACTIVE_SHARD : null;
    await runDualRangeLanePass({
        lane: 'uhd',
        passLabel: 'Pass 7: 2160p 4K',
        qualityName: '2160p',
        tier,
        level: '5.2',
        bitrateK: 20000,
        maxrateK: 24000,
        bufsizeK: 36000,
        manifestBitrate: 20000000,
        rawFilePath,
        hlsOutputDir,
        driveId,
        streamFolderId,
        streamFolderName,
        masterPlaylistPath,
        meta,
        stagePrefix: '⚡ กำลังหั่น 4K UHD (2160p)',
        shard,
    });
}

function writeGithubOutput(entries) {
    const outPath = process.env.GITHUB_OUTPUT;
    const lines = Object.entries(entries).map(([k, v]) => `${k}=${v}`);
    console.log('[GITHUB_OUTPUT]\n' + lines.join('\n'));
    if (outPath) {
        fs.appendFileSync(outPath, lines.join('\n') + '\n', 'utf8');
    }
}

async function saveProbeMetaToDb(meta) {
    if (!meta?.hasDimensions) return;
    try {
        const probeJson = JSON.stringify({
            run_id: TRANSCODE_RUN_ID,
            srcWidth: meta.srcWidth,
            srcHeight: meta.srcHeight,
            copyTier: meta.copyTier,
            duration: meta.duration,
            fps: Number(meta.fps) || 0,
            isHdr: Boolean(meta.isHdr),
            hdrType: meta.hdrType || null,
            resolutionLabel: meta.resolutionLabel || null,
        });
        if (versionNum) {
            await sql`
                UPDATE video_versions
                SET lane_progress = jsonb_set(
                    COALESCE(lane_progress, '{}'::jsonb),
                    '{probe_meta}',
                    ${probeJson}::jsonb,
                    true
                )
                WHERE id = ${versionNum} AND video_id = ${vidNum};
            `;
        } else {
            await sql`
                UPDATE videos
                SET lane_progress = jsonb_set(
                    COALESCE(lane_progress, '{}'::jsonb),
                    '{probe_meta}',
                    ${probeJson}::jsonb,
                    true
                )
                WHERE id = ${vidNum};
            `;
        }
    } catch (_) { }
}

/**
 * Plan 1080p, 2K and 4K shards at 4-second boundaries without downloading the full source.
 */
async function runPlanShardedLane({ driveId, targetLane = 'uhd' }) {
    const tier = LANE_TIERS[targetLane];
    const { number, shortRes, title } = SHARDED_LANES[targetLane];
    const laneTitle = `Lane ${number} (${title})`;
    const outputFlagKey = `needs_${targetLane}`;

    await ensureDbSchemaOnce();
    const token = await getGraphToken();
    const rawSource = await locateRawSourceOnOneDrive(token, driveId, RAW_FILE_NAME);
    if (!rawSource) {
        throw new Error(`ไม่พบไฟล์ /raw/${RAW_FILE_NAME} บน OneDrive (404)`);
    }

    let srcWidth = 0;
    let srcHeight = 0;
    let durationSec = 0;
    let fps = 30;
    let isHdr = false;
    let resolvedVia = '';

    let extras = false;
    let sourceCodec = 'unknown';
    let copy = false;
    // Probe the complete virtual file, including indexes stored in the final part.
    if (rawSource.downloadUrl) {
        let reader;
        try {
            if (rawSource.isMultipart) reader = await openRangeSource(rawSource, async () =>
                locateRawSourceOnOneDrive(await getGraphToken(), driveId, RAW_FILE_NAME));
            const remoteProbe = await probeVideo(reader?.url || rawSource.downloadUrl, 30000, reader);
            const remoteMeta = parseProbeMeta(remoteProbe);
            if (remoteMeta.hasDimensions) {
                srcWidth = remoteMeta.srcWidth;
                srcHeight = remoteMeta.srcHeight;
                durationSec = remoteMeta.duration;
                fps = Number(remoteMeta.fps) || 30;
                isHdr = Boolean(remoteMeta.isHdr);
                copy = remoteMeta.copyTier === tier;
                sourceCodec = remoteMeta.sourceCodec;
                extras = Boolean(remoteMeta.hiResEligible || remoteMeta.hasAtmos || remoteMeta.dolbyVision?.supported);
                resolvedVia = 'remote-ffprobe';
                if (process.env.PLAN_VIDEO === '1') {
                    const plans = videoPlan(remoteMeta, ONLY_LANE);
                    writeGithubOutput({ ...Object.fromEntries(Object.entries(plans).map(([k,v]) => [k, JSON.stringify(v)])),
                        extras: String(planExtras(plans, ONLY_LANE, extras)) });
                    return;
                }
            }
        } catch (error) {
            if (process.env.PLAN_VIDEO === '1') throw error;
        } finally { reader?.close(); }
    }
    if (process.env.PLAN_VIDEO === '1') {
        throw Error('Source probe failed before planning');
    }

    const readDbHints = async () => {
        const rows = versionNum
            ? await sql`SELECT duration, resolution, fps, codec, ready_qualities, lane_progress FROM video_versions WHERE id = ${versionNum} AND video_id = ${vidNum} LIMIT 1;`
            : await sql`SELECT duration, resolution, fps, codec, ready_qualities, lane_progress FROM videos WHERE id = ${vidNum} LIMIT 1;`;
        return rows?.[0] || null;
    };

    // 2. Multi-part upload (or remote probe missed): inspect DB probe_meta or existing metadata (e.g. re-run)
    const needsDuration = !durationSec && supportsRendition(srcWidth, srcHeight, tier);
    if (targetLane !== 'fast_sd' && (!srcWidth || !srcHeight || needsDuration)) {
        const maxWaitMs = ONLY_LANE ? 10_000 : 10 * 60 * 1000;
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() <= deadline) {
            const row = await readDbHints();
            const pm = row?.lane_progress?.probe_meta;
            if (pm && Number(pm.srcWidth) > 0 && Number(pm.srcHeight) > 0 &&
                (!['hd', 'fhd'].includes(targetLane) || pm.run_id === TRANSCODE_RUN_ID || ONLY_LANE)) {
                srcWidth = Number(pm.srcWidth);
                srcHeight = Number(pm.srcHeight);
                durationSec = Number(pm.duration) || Number(row.duration) || 0;
                fps = Number(pm.fps) || Number(row?.fps) || 30;
                isHdr = Boolean(pm.isHdr);
                copy = pm.copyTier === tier;
                resolvedVia = 'db-probe-meta';
                break;
            }
            const dbDur = Number(row?.duration) || 0;
            const dbRes = String(row?.resolution || '').toLowerCase();
            // A display label such as 1080p can describe a cropped 1920x800
            // source. Wait for measured dimensions before splitting Full HD.
            if (!['hd', 'fhd'].includes(targetLane) && dbDur > 0 && dbRes) {
                const looks4k = /4k|2160/.test(dbRes);
                const looks2k = /2k|1440/.test(dbRes);
                srcWidth = looks4k ? 3840 : looks2k ? 2560 : 1920;
                srcHeight = looks4k ? 2160 : looks2k ? 1440 : 1080;
                durationSec = dbDur;
                fps = Number(row?.fps) || 30;
                const rq = Array.isArray(row?.ready_qualities) ? row.ready_qualities : [];
                isHdr = rq.some((q) => Boolean(q?.is_hdr));
                resolvedVia = 'db-metadata';
                break;
            }
            if (Date.now() + 5000 > deadline) break;
            console.log(`⏳ [plan_${targetLane}] รอ Lane 1 วิเคราะห์สเปกวิดีโอ (Multi-Part) ใน DB...`);
            await new Promise((r) => setTimeout(r, 5000));
        }
    }

    // Without a trustworthy duration, use one runner instead of guessing cuts.
    if (targetLane !== 'fast_sd' && srcWidth && srcHeight && !supportsRendition(srcWidth, srcHeight, tier)) {
        await logger.log(
            `⏭️ [${shortRes} Planner] ข้าม ${laneTitle} เนื่องจากต้นฉบับ ${srcWidth}x${srcHeight} ต่ำกว่า ${tier}p (${resolvedVia})`
        );
        await updateLaneProgress({ lane: targetLane, lanePct: 100, status: 'PROCESSING', stageDetail: null });
        writeGithubOutput({
            [outputFlagKey]: 'false',
            needs_lane: 'false',
            shard_count: '0',
            // Non-empty placeholder prevents GitHub Actions empty-matrix evaluation error while job `if:` skips execution
            shard_matrix: '[{"index":0,"count":1,"label":"skip","startSec":0,"endSecStr":"","durationSec":0}]',
            is_hdr: String(isHdr),
            fps: String(Math.round(fps || 30)),
        });
        return;
    }

    const sourceEdge = Math.max(srcWidth, srcHeight);
    const rateKey = [targetLane, sourceCodec, getSourceResolutionLabel(srcWidth, srcHeight), fps >= 48 ? 60 : 30, isHdr ? 'HDR' : 'SDR'].join(':');
    const measuredSpeed = Number(JSON.parse(process.env.TRANSCODE_RATES || '{}')[rateKey]) || 0;
    const plan = computeLaneShardPlan({
        lane: targetLane, durationSec, isHdr, fps, sourceEdge, measuredSpeed, guardJobDuration: true,
        queueSlices: process.env.TRANSCODE_QUEUE === '1', maxShards: copy ? 1 : undefined,
    });
    const matrix = plan.shards.map((s) => ({
        index: s.index,
        count: s.count,
        label: s.label,
        startSec: s.startSec,
        endSecStr: s.endSec != null ? String(s.endSec) : '',
        durationSec: s.durationSec, rateKey, extras: targetLane === 'fast_sd' && extras,
    }));

    const fpsTag = Math.round(fps || 30) > 0 ? ` ${Math.round(fps)}fps` : '';
    const modeDesc = plan.isSharded
        ? `แบ่งหั่น ${shortRes} เป็น ${plan.shardCount} ช่วง (${plan.shards.map((s) => `${formatTime(s.startSec)}–${s.endSec != null ? formatTime(s.endSec) : formatTime(durationSec)}`).join(', ')})`
        : `ใช้ ${shortRes} 1 เครื่องเดียว (${durationSec > 0 ? formatTime(durationSec) + ' นาที' : 'ยังไม่ทราบความยาว'})`;
    const sourceDesc = resolvedVia
        ? `${srcWidth}x${srcHeight}${fpsTag}${isHdr ? ' HDR' : ' SDR'} (${resolvedVia})`
        : 'ตรวจสเปกหลังดาวน์โหลด';
    await logger.log(`🧩 [${shortRes} Planner] ${modeDesc} • ${sourceDesc}`);

    writeGithubOutput({
        [outputFlagKey]: 'true',
        needs_lane: 'true',
        shard_count: String(plan.shardCount),
        shard_matrix: JSON.stringify(matrix),
        is_hdr: String(isHdr),
        fps: String(Math.round(fps || 30)),
    });
}

async function fetchStreamJsonFile(driveId, streamFolderId, fileName) {
    const token = await getGraphToken();
    const res = await fetchWithRetry(
        `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${streamFolderId}:/${encodeURIComponent(fileName)}`,
        { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`ไม่สามารถอ่าน ${fileName} จาก OneDrive (${res.status})`);
    const item = await res.json();
    const dlUrl = item['@microsoft.graph.downloadUrl'];
    if (!dlUrl) throw new Error(`${fileName} ไม่มี downloadUrl`);
    const contentRes = await fetchWithRetry(dlUrl);
    if (!contentRes.ok) throw new Error(`ดาวน์โหลด ${fileName} ไม่สำเร็จ (${contentRes.status})`);
    const parsed = await contentRes.json();
    return { itemId: item.id, data: parsed };
}

/**
 * Merge a rendition after all its parallel shards succeed.
 * Stitches `shard_{tier}_s0.json ... shard_{tier}_s{N-1}.json` (and `_hdr` if HDR) into
 * seamless VOD `.m3u8`, updates `master.m3u8`, and deletes temp shard JSONs.
 */
async function runMergeShardedLane({ sdGroup = process.env.SD_GROUP, driveId, streamFolderName, masterPlaylistPath, tempDir, targetLane = 'uhd' }) {
    const baseQuality = sdGroup === 'standard' ? '240p' : `${LANE_TIERS[targetLane]}p`;
    const sd = targetLane === 'fast_sd';
    const candidateQualities = sd ? [baseQuality] : [baseQuality, `${baseQuality}_hdr`];
    const { shortRes, title: displayRes } = SHARDED_LANES[targetLane];

    await ensureDbSchemaOnce();
    if (SHARD_COUNT <= 1 && !sdGroup) {
        await logger.log(`ℹ️ [${shortRes} Merger] รันแบบ 1 เครื่องเดียว (เผยแพร่ ${baseQuality}.m3u8 ไปแล้ว) — ข้ามขั้นตอนรวม Shard`);
        return;
    }

    const dbRows = versionNum
        ? await sql`SELECT onedrive_folder_id FROM video_versions WHERE id = ${versionNum} AND video_id = ${vidNum} LIMIT 1;`
        : await sql`SELECT onedrive_folder_id FROM videos WHERE id = ${vidNum} LIMIT 1;`;
    const streamFolderId =
        dbRows?.[0]?.onedrive_folder_id || (await ensureFolderExists(driveId, `streams/${streamFolderName}`));

    const hlsOutputDir = path.join(tempDir, 'hls');
    fs.mkdirSync(hlsOutputDir, { recursive: true });

    const qualitiesToRegister = [];
    const tempItemIdsToDelete = [];
    let latestVideoMeta = null;
    const mergedSummaryParts = [];

    for (const qualityName of candidateQualities) {
        // Dual-range inputs produce an SDR fMP4 rendition AND a matching HDR
        // rendition. Ordinary SDR inputs use TS and have no HDR shards.
        if (!sd && qualityName !== baseQuality && !qualitiesToRegister[0].is_fmp4) break;
        const fetched = [];
        for (let start = 0; start < SHARD_COUNT; start += 6) {
            fetched.push(...await Promise.all(
                Array.from({ length: Math.min(6, SHARD_COUNT - start) }, (_, idx) =>
                    fetchStreamJsonFile(driveId, streamFolderId, getShardManifestFileName(qualityName, start + idx))
                )
            ));
        }
        const manifests = fetched.map((entry, index) => {
            const shard = entry?.data;
            if (!shard || shard.runId !== TRANSCODE_RUN_ID || shard.shardCount !== SHARD_COUNT ||
                shard.shardIndex !== index || shard.qualityName !== qualityName || shard.qualityMeta?.name !== qualityName) {
                throw new Error(`ไม่พบ Shard ${index + 1}/${SHARD_COUNT} ของ ${qualityName} ที่ตรงกับรอบงานนี้`);
            }
            return shard;
        });
        if (sd) {
            const { sdTiers, videoMeta } = manifests[0];
            let next = 0;
            for (const manifest of manifests) {
                if (manifest.startSec !== next || manifest.startSec % 500 ||
                    JSON.stringify(manifest.sdTiers) !== JSON.stringify(sdTiers)) {
                    throw Error('Inconsistent SD shard boundaries or renditions');
                }
                next += manifest.seconds;
            }
            if (next !== videoMeta.duration) throw Error('Incomplete storyboard coverage');
            if (qualityName === baseQuality) {
                candidateQualities.push(...sdTiers.slice(1).map(t => t + 'p'));
            }
        }
        const mergedPlaylist = mergeHlsShardManifests(manifests);
        const outPlaylistName = `${qualityName}.m3u8`;
        const outPlaylistPath = path.join(hlsOutputDir, outPlaylistName);
        fs.writeFileSync(outPlaylistPath, mergedPlaylist.playlistText, 'utf8');
        qualitiesToRegister.push(manifests[0].qualityMeta);
        if (manifests[0].videoMeta) latestVideoMeta = manifests[0].videoMeta;
        for (const p of fetched) {
            if (p.itemId) tempItemIdsToDelete.push(p.itemId);
        }
        mergedSummaryParts.push(
            `${qualityName} (${mergedPlaylist.totalSegments} ชิ้น / ${formatTime(mergedPlaylist.totalDurationSec)} นาที)`
        );
    }

    // Validate every required shard before replacing any published playlist.
    if (sd) {
        for (const [suffix, grid, width] of [['_sd', 10, 160], ['_hd', 5, 320], ['', 10, 160]]) {
            if (sdGroup && (suffix === '_hd') !== (sdGroup === 'standard')) continue;
            const name = 'thumbnails' + suffix + '.vtt';
            const file = path.join(hlsOutputDir, name);
            fs.writeFileSync(file, generateWebVTT({
                duration: latestVideoMeta.duration, cols: grid, rows: grid,
                width, height: width * 9 / 16, prefix: 'sprite' + suffix + '_',
            }));
            await uploadFileToOneDrive(driveId, streamFolderId, name, file);
        }
    }
    for (const quality of qualitiesToRegister) {
        const name = `${quality.name}.m3u8`;
        await uploadFileToOneDrive(driveId, streamFolderId, name, path.join(hlsOutputDir, name));
    }

    const merged = await registerQualitiesAndPublishMaster(
        driveId,
        streamFolderId,
        hlsOutputDir,
        qualitiesToRegister
    );

    // Best-effort cleanup of temporary shard_*.json manifests on OneDrive
    const token = await getGraphToken();
    for (let start = 0; start < tempItemIdsToDelete.length; start += 6) {
        await Promise.all(tempItemIdsToDelete.slice(start, start + 6).map((itemId) =>
            fetchWithRetry(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${itemId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            }).catch(() => { })
        ));
    }

    const readyNames = merged.map((q) => q.name).join(', ');
    await updateLaneProgress({
        lane: targetLane,
        lanePct: 100,
        status: 'READY',
        stageDetail: `⚡ รวม ${displayRes} (${SHARD_COUNT} Shards) สำเร็จ! พร้อมรับชม (${readyNames})`,
        invalidateCache: true,
        extra: {
            onedrive_folder_id: streamFolderId,
            hls_folder_path: `/streams/${streamFolderName}`,
            master_playlist_path: masterPlaylistPath,
            ...(latestVideoMeta || {}),
            ...(sd && sdGroup !== 'standard' ? { storyboard_vtt_path: `/streams/${streamFolderName}/thumbnails.vtt` } : {}),
        },
    });
    await logger.log(
        `🎉 [${shortRes} Merger] รวม ${mergedSummaryParts.join(' + ')} จาก ${SHARD_COUNT} Shards และอัปเดต master.m3u8 เรียบร้อย (พร้อมแล้ว: ${readyNames})`,
        { level: 'success' }
    );
}

/**
 * FINALIZE JOB (`finalize`):
 * - Publishes authoritative final master.m3u8 from all completed qualities of this run
 * - Deletes /raw/{RAW_FILE_NAME} ONLY if all 5 lanes succeeded AND AI workers are idle
 * - Marks 100% READY (or FAILED if zero qualities succeeded)
 */
async function runFinalize({ driveId, streamFolderName, masterPlaylistPath, tempDir }) {
    await ensureDbSchemaOnce();

    const laneResults = {
        sd: process.env.LANE_SD_RESULT || 'success',
        merge_sd: process.env.LANE_MERGE_SD_RESULT || 'success',
        plan_fast_sd: process.env.LANE_PLAN_FAST_SD_RESULT || 'success',
        merge_fast_sd: process.env.LANE_MERGE_FAST_SD_RESULT || 'success',
        sd_extras: process.env.LANE_SD_EXTRAS_RESULT || 'success',
        fast_sd: (process.env.LANE_FAST_SD_RESULT || 'success').trim().toLowerCase(),
        hd: (process.env.LANE_HD_RESULT || 'success').trim().toLowerCase(),
        plan_hd: process.env.LANE_PLAN_HD_RESULT || 'success',
        merge_hd: process.env.LANE_MERGE_HD_RESULT || 'success',
        plan_fhd: (process.env.LANE_PLAN_FHD_RESULT || 'success').trim().toLowerCase(),
        fhd: (process.env.LANE_FHD_RESULT || 'success').trim().toLowerCase(),
        merge_fhd: (process.env.LANE_MERGE_FHD_RESULT || 'success').trim().toLowerCase(),
        plan_qhd: (process.env.LANE_PLAN_QHD_RESULT || 'success').trim().toLowerCase(),
        qhd: (process.env.LANE_QHD_RESULT || 'success').trim().toLowerCase(),
        merge_qhd: (process.env.LANE_MERGE_QHD_RESULT || 'success').trim().toLowerCase(),
        plan_uhd: (process.env.LANE_PLAN_UHD_RESULT || 'success').trim().toLowerCase(),
        uhd: (process.env.LANE_UHD_RESULT || 'success').trim().toLowerCase(),
        merge_uhd: (process.env.LANE_MERGE_UHD_RESULT || 'success').trim().toLowerCase(),
    };
    const failedJobs = Object.keys(laneResults)
        .filter(name => !['success', 'skipped'].includes(laneResults[name]));
    const failedLanes = failedJobs.map(name => `${name}(${laneResults[name]})`);
    const allLanesSucceeded = failedLanes.length === 0;

    const dbRows = versionNum
        ? await sql`SELECT onedrive_folder_id, ready_qualities, error_message FROM video_versions WHERE id = ${versionNum} AND video_id = ${vidNum} LIMIT 1;`
        : await sql`SELECT onedrive_folder_id, ready_qualities, error_message FROM videos WHERE id = ${vidNum} LIMIT 1;`;

    const row = dbRows?.[0] || {};
    const readyQualities = normalizeQualitiesList(row.ready_qualities);
    const existingError = (row.error_message || '').trim();

    if (readyQualities.length === 0) {
        const failReason = existingError || `ไม่มีความละเอียดใดแปลงสำเร็จ (Lanes failed: ${failedLanes.join(', ') || 'unknown'})`;
        await logger.log(`❌ Finalize: การแปลง HLS ล้มเหลวทุกความละเอียด — ${failReason}`, { level: 'error' });
        await setFinalDbStatus({
            status: 'FAILED',
            progress: 0,
            stageDetail: 'การแปลงไฟล์ล้มเหลว',
            errorMsg: failReason,
        });
        process.exit(1);
    }

    const streamFolderId = row.onedrive_folder_id || (await ensureFolderExists(driveId, `streams/${streamFolderName}`));
    const hlsOutputDir = path.join(tempDir, 'hls');
    fs.mkdirSync(hlsOutputDir, { recursive: true });

    const finalMasterPath = path.join(hlsOutputDir, 'master.m3u8');
    fs.writeFileSync(finalMasterPath, buildMasterM3U8(readyQualities));
    await uploadFileToOneDrive(driveId, streamFolderId, 'master.m3u8', finalMasterPath);

    const finalQualitiesText = readyQualities.map((q) => q.name).join(', ');
    await logger.log(`📋 Finalize: อัปโหลด master.m3u8 ฉบับสมบูรณ์ (${finalQualitiesText}) เรียบร้อยแล้ว`);

    if (allLanesSucceeded && !ONLY_LANE && RAW_FILE_NAME) {
        try {
            const checkRows = versionNum
                ? await sql`
                    SELECT audio_status, sprite_status, rating_check_status
                    FROM videos
                    WHERE id = ${vidNum} AND raw_file_name = ${RAW_FILE_NAME}
                    LIMIT 1;
                `.catch(() => [])
                : await sql`
                    SELECT audio_status, sprite_status, rating_check_status
                    FROM videos
                    WHERE id = ${vidNum}
                    LIMIT 1;
                `.catch(() => []);
            const st = checkRows?.[0] || {};
            const otherWorkersBusy =
                st.audio_status === 'extracting' ||
                st.audio_status === 'queued' ||
                st.sprite_status === 'generating' ||
                st.sprite_status === 'queued' ||
                st.rating_check_status === 'analyzing';

            if (otherWorkersBusy) {
                await logger.log(`ℹ️ เก็บไฟล์ดิบ /raw/${RAW_FILE_NAME} ไว้ชั่วคราวเพราะ AI Audio/Vision Worker กำลังใช้งานอยู่`);
            } else {
                const token = await getGraphToken();
                const itemRes = await fetchWithRetry(
                    `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/raw/${encodeURIComponent(RAW_FILE_NAME)}?select=id`,
                    { headers: { Authorization: `Bearer ${token}` } }
                );
                if (itemRes.ok) {
                    const itemData = await itemRes.json();
                    await logger.log(`🗑️ กำลังลบไฟล์ต้นฉบับ /raw/${RAW_FILE_NAME} หลังหั่น HLS ครบถ้วน...`, { toDb: false });
                    await fetchWithRetry(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${itemData.id}`, {
                        method: 'DELETE',
                        headers: { Authorization: `Bearer ${await getGraphToken()}` },
                    });
                    console.log('✅ Raw file deleted.');
                }
            }
        } catch (delErr) {
            console.warn('⚠️ Could not delete raw file:', delErr.message);
        }
    } else if (!allLanesSucceeded) {
        await logger.log(
            `⚠️ เก็บไฟล์ต้นฉบับ /raw/${RAW_FILE_NAME} ไว้เนื่องจากมี Lane ล้มเหลว (${failedLanes.join(', ')}) — สามารถกด Re-run failed jobs ได้`,
            { level: 'warn' }
        );
    }

    const finalAudioSample = readyQualities.find((q) => q.audio_channels != null) || null;
    const finalExtra = {
        onedrive_folder_id: streamFolderId,
        hls_folder_path: `/streams/${streamFolderName}`,
        master_playlist_path: masterPlaylistPath,
        codec: readyQualities.some((q) => q.is_hdr)
            ? (readyQualities.some((q) => q.hdr_codec === 'av01') ? 'av01' : 'hevc')
            : null,
        audio_channels: finalAudioSample ? finalAudioSample.audio_channels : null,
    };

    if (allLanesSucceeded) {
        await setFinalDbStatus({
            status: 'READY',
            progress: 100,
            stageDetail: `เสร็จสมบูรณ์ทุกความละเอียด (${finalQualitiesText}) พร้อมรับชมแบบเต็มประสิทธิภาพ`,
            errorMsg: '',
            extra: finalExtra,
        });
        await logger.log(`🎉 เสร็จสมบูรณ์ 100% (${finalQualitiesText}) พร้อมรับชมแล้ว!`, { level: 'success' });
    } else {
        const partialWarn = `บาง Lane ล้มเหลว (${failedLanes.join(', ')})${existingError ? `: ${existingError}` : ''}`;
        await setFinalDbStatus({
            status: 'READY',
            progress: 100,
            stageDetail: `พร้อมรับชมบางความละเอียด (${finalQualitiesText}) • บาง Lane ล้มเหลว (เก็บไฟล์ต้นฉบับไว้ให้ลองใหม่)`,
            errorMsg: partialWarn,
            failedJobs,
            extra: finalExtra,
        });
        await logger.log(`⚠️ Finalize: พร้อมรับชม (${finalQualitiesText}) แต่ ${partialWarn}`, { level: 'warn' });
        process.exit(1);
    }
}

// 4. Main Entrypoint
async function main() {
    const streamWorkKey = versionNum ? `${vidNum}_v${versionNum}` : String(vidNum);
    const streamFolderName = versionNum ? `stream_vid_${vidNum}_v${versionNum}` : `stream_vid_${vidNum}`;
    const masterPlaylistPath = `/streams/${streamFolderName}/master.m3u8`;
    const laneWorkTag =
        typeof ACTIVE_SHARD !== 'undefined' && ACTIVE_SHARD
            ? `${TRANSCODE_LANE}_s${ACTIVE_SHARD.index}`
            : TRANSCODE_LANE;
    let reader;
    let tempDir = path.resolve('./temp_transcode', `${streamWorkKey}_${laneWorkTag}`);

    try {
        await ensureDbSchemaOnce();
        const driveId = await getUserDriveId();

        // Lightweight jobs that need no raw download or FFmpeg
        if (TRANSCODE_LANE === 'finalize') {
            fs.mkdirSync(tempDir, { recursive: true });
            await runFinalize({ driveId, streamFolderName, masterPlaylistPath, tempDir });
            return;
        }
        if (TRANSCODE_LANE.startsWith('plan_')) {
            await runPlanShardedLane({ driveId, targetLane: TRANSCODE_LANE.slice('plan_'.length) });
            return;
        }
        if (TRANSCODE_LANE.startsWith('merge_')) {
            fs.mkdirSync(tempDir, { recursive: true });
            await runMergeShardedLane({
                driveId, streamFolderName, masterPlaylistPath, tempDir,
                targetLane: TRANSCODE_LANE.slice('merge_'.length),
            });
            return;
        }

        const runnerSpecs = getRunnerSpecs();
        console.log(`🖥️ Runner Machine Specs [${TRANSCODE_LANE}]:`, JSON.stringify(runnerSpecs, null, 2));
        await logger.log(
            `🎬 เริ่ม ${LANE_DISPLAY_LABELS[TRANSCODE_LANE]} #${vidNum}${versionNum ? ` (Version #${versionNum})` : ''} บน ${runnerSpecs.cpuModel} (${runnerSpecs.cpuCores} Cores, Disk ${runnerSpecs.diskSpace})`
        );

        if ((TRANSCODE_LANE === 'fast_sd' && !SHARD_INDEX) || TRANSCODE_LANE === 'all') {
            await updateLaneProgress({
                lane: 'fast_sd',
                lanePct: 5,
                status: 'PROCESSING',
                stageDetail: `GitHub Actions (Dynamic Queue) พร้อมทำงาน: ${runnerSpecs.cpuModel} (${runnerSpecs.cpuCores} Cores)`,
                extra: { runner_specs: runnerSpecs },
            });
        }

        // Locate raw file (or multi-part folder) on OneDrive
        console.log(`🔍 Locating /raw/${RAW_FILE_NAME} on OneDrive...`);
        const token = await getGraphToken();
        const rawSource = await locateRawSourceOnOneDrive(token, driveId, RAW_FILE_NAME);
        if (!rawSource) {
            throw new Error(`ไม่พบไฟล์ /raw/${RAW_FILE_NAME} บน OneDrive (404)`);
        }

        const rawFileSize = rawSource.totalBytes || 0;
        const downloadUrl = rawSource.downloadUrl;

        // Fast remote ffprobe pre-check for Lane 2 (720p), Lane 3 (1080p), Lane 4 (2K) & Lane 5 (4K):
        // Avoid downloading multi-GB raw files when source resolution is below this lane's threshold!
        const laneTier = TRANSCODE_LANE === 'fast_sd' && !ACTIVE_SHARD ? null : LANE_TIERS[TRANSCODE_LANE];
        let copyToDisk = process.env.COPY_SOURCE === '1' && !ACTIVE_SHARD && laneTier >= 720;
        let remoteProbe;
        if (!copyToDisk && laneTier && downloadUrl) {
            try {
                reader = await openRangeSource(rawSource, async () =>
                    locateRawSourceOnOneDrive(await getGraphToken(), driveId, RAW_FILE_NAME));
            } catch (error) {
                // A full file transfer would add even more requests during a throttle.
                if (error.status === 429) throw error;
                await logger.log('Range unavailable, falling back to full download', { level: 'warn' });
            }
            remoteProbe = await probeVideo(reader?.url || downloadUrl, 30000, reader);
            const remoteMeta = parseProbeMeta(remoteProbe);
            if (!remoteMeta.hasDimensions && reader?.deferredMs) {
                throw Error('Source probe failed after OneDrive throttling, skipping full download');
            }
            copyToDisk = !ACTIVE_SHARD && laneTier >= 720 && remoteMeta.copyTier === laneTier;
            if (!remoteMeta.hasDimensions || copyToDisk) {
                reader?.close();
                reader = null;
            }
            if (TRANSCODE_LANE !== 'fast_sd' && remoteMeta.hasDimensions && !supportsRendition(remoteMeta.srcWidth, remoteMeta.srcHeight, laneTier)) {
                await logger.log(
                    `⏭️ ข้าม ${LANE_DISPLAY_LABELS[TRANSCODE_LANE]} โดยไม่ต้องดาวน์โหลด (ต้นฉบับ ${remoteMeta.srcWidth}x${remoteMeta.srcHeight} ต่ำกว่า ${laneTier}p)`
                );
                await updateLaneProgress({ lane: TRANSCODE_LANE, lanePct: 100, status: 'PROCESSING', stageDetail: null });
                return;
            }
        }

        // Select work directory (/dev/shm for small files, freed NVMe SSD for large files)
        if (!copyToDisk) tempDir = selectOptimalWorkDir(streamWorkKey, rawFileSize, TRANSCODE_LANE);
        const rawFilePath = reader?.url || path.join(tempDir, 'raw_' + RAW_FILE_NAME);
        const hlsOutputDir = path.join(tempDir, 'hls');
        fs.mkdirSync(tempDir, { recursive: true });
        fs.mkdirSync(hlsOutputDir, { recursive: true });
        await logger.log(
            `📂 โฟลเดอร์ทำงาน: ${tempDir.startsWith('/dev/shm') ? '/dev/shm (RAM Disk)' : tempDir} | ขนาดต้นฉบับ ${(rawFileSize / (1024 * 1024)).toFixed(1)} MB${rawSource.isMultipart ? ` (${rawSource.parts.length} ส่วนขนาน)` : ''}`,
            { toDb: false }
        );

        if (!reader && laneTier) {
            const disk = fs.statfsSync(tempDir);
            const required = copyToDisk ? 2 * rawFileSize + 1024 ** 3 : rawFileSize;
            if (disk.bavail * disk.bsize < required) throw Error('Insufficient disk for full source download');
        }
        if (reader) await logger.log('Reading source via HTTP Range: ' + laneWorkTag);
        else if (copyToDisk) {
            await logger.log('Stream Copy: downloading to runner disk (max 2 connections)');
            await downloadCopySource(rawSource, rawFilePath, async () =>
                locateRawSourceOnOneDrive(await getGraphToken(), driveId, RAW_FILE_NAME));
            await logger.log('Stream Copy: local source ready');
        } else await downloadRawSourceFromOneDrive(rawSource, rawFilePath, {
            label: `ไฟล์ต้นฉบับ (${RAW_FILE_NAME})`,
            logger,
            stallTimeoutMs: 120000,
        });

        // Reuse the remote index probe when streaming a shard.
        const [probeData, streamFolderId] = await Promise.all([
            reader ? remoteProbe : probeVideo(rawFilePath, 30000),
            ensureFolderExists(driveId, `streams/${streamFolderName}`),
        ]);

        let meta = parseProbeMeta(probeData);
        if (!meta.hasDimensions) {
            await logger.log('⚠️ ffprobe ยังอ่านขนาดวิดีโอไม่ได้ กำลังลองตรวจไฟล์ต้นฉบับอีกครั้ง', { level: 'warn' });
            meta = parseProbeMeta(await probeVideo(rawFilePath, 60000));
            if (!meta.hasDimensions) {
                throw new Error('ffprobe ไม่สามารถอ่านความกว้างและความสูงของวิดีโอต้นฉบับ');
            }
        }
        const hdrTag = meta.isHdr
            ? ` | 🌈 Dual-Range HDR (${meta.hdrType} • ${meta.pixFmt}${meta.hdrMaxNits ? ` • ${meta.hdrMaxNits}nit / MaxCLL ${meta.hdrMaxCll}` : ''}) -> 144p–4K H.264 SDR + 720p–4K HEVC 10-bit (hvc1) HDR10 fMP4`
            : ` | SDR (${meta.pixFmt}) -> H.264`;
        const hiResTag = meta.hiResEligible
            ? ` + 🎧 Hi-Res ${meta.hiResBitDepth}-bit/${(meta.hiResSampleRate / 1000).toFixed(meta.hiResSampleRate % 1000 === 0 ? 0 : 1)}kHz ${meta.hiResFormat.toUpperCase()}`
            : '';
        const audioTag = meta.hasAudio
            ? ` | 🔊 Audio: ${meta.audioLabel} (${meta.srcAudioCodec} -> ${meta.audioBitrateK}k AAC${hiResTag})`
            : ' | 🔇 No Audio';
        await logger.log(
            `📐 สเปกจาก ffprobe: ${meta.srcWidth}x${meta.srcHeight} (${meta.resolutionLabel}), ยาว ${formatDurationShort(meta.duration)}, ${meta.fps} fps, Source: ${meta.sourceCodec}, Bitrate: ${Math.round(meta.bitrate / 1000)} kbps${hdrTag}${audioTag}`
        );
        if (typeof saveProbeMetaToDb === 'function') {
            await saveProbeMetaToDb(meta);
        }

        const laneCtx = {
            driveId,
            streamFolderId,
            streamFolderName,
            masterPlaylistPath,
            rawFilePath,
            hlsOutputDir,
            meta,
            runnerSpecs,
        };

        if (TRANSCODE_LANE === 'sd_extras') {
            await finishSdExtras(laneCtx);
        } else if (TRANSCODE_LANE === 'fast_sd') {
            if (ACTIVE_SHARD?.index || SD_GROUP === 'standard') await runSdSlice(laneCtx, ACTIVE_SHARD);
            else await runLaneFastSd({ ...laneCtx, shard: ACTIVE_SHARD });
        } else if (TRANSCODE_LANE === 'hd') {
            await runLaneHd(laneCtx);
        } else if (TRANSCODE_LANE === 'fhd') {
            await runLaneFhd(laneCtx);
        } else if (TRANSCODE_LANE === 'qhd') {
            await runLaneQhd(laneCtx);
        } else if (TRANSCODE_LANE === 'uhd') {
            await runLaneUhd(laneCtx);
        } else {
            // Legacy 'all' mode (local CLI fallback): run all 5 lanes + finalize sequentially
            await runLaneFastSd(laneCtx);
            await runLaneHd(laneCtx);
            await runLaneFhd(laneCtx);
            await runLaneQhd(laneCtx);
            await runLaneUhd(laneCtx);
            await runFinalize({ driveId, streamFolderName, masterPlaylistPath, tempDir });
        }
    } catch (err) {
        console.error(`❌ [Transcode Worker Error - ${TRANSCODE_LANE}]:`, err);
        await logger.log(`❌ การแปลง HLS (${TRANSCODE_LANE}) ล้มเหลว: ${err.message}`, { level: 'error' }).catch(() => { });
        if (IS_PARALLEL_LANE && (ONLY_LANE || process.env.FINAL_PROBE !== '1')) {
            // In parallel mode, record error without downgrading READY status; finalize decides final status!
            await recordLaneError(`[${TRANSCODE_LANE}] ${err.message}`);
        } else {
            await setFinalDbStatus({
                status: 'FAILED',
                progress: 0,
                stageDetail: 'การแปลงไฟล์ล้มเหลว',
                errorMsg: err.message,
            });
        }
        process.exitCode = 1;
    } finally {
        reader?.close();
        if (reader) console.log('Range bytes fetched:', reader.bytes);
        try {
            if (fs.existsSync(tempDir)) {
                fs.rmSync(tempDir, { recursive: true, force: true });
            }
        } catch (_) { }
    }
}

main();
