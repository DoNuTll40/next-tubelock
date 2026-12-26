/**
 * TubeLock GitHub Actions Worker #2:
 * Detailed Sprite Sheet Grid Generator & Gemini Vision Content Rating Verifier
 *
 * Flow:
 * 1. Download video from OneDrive /raw/{RAW_FILE_NAME} (or existing sprite from /streams/stream_vid_{VIDEO_ID})
 * 2. Generate Detailed 5x5 (25-frame) High-Clarity Sprite Sheet Grid covering the entire video duration
 * 3. Upload vision_sprite_grid.jpg to OneDrive & save compact preview Data URL to DB (sprite_status = 'ready')
 * 4. Send Detailed Sprite Sheet Grid + User's chosen Content Rating to Gemini Vision AI
 * 5. Compare AI's rating assessment against user's selection (after READY or when user clicks AI Auto-Verify)
 *    and persist verification result + rating into Neon DB!
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { neon } from '@neondatabase/serverless';
import { EVALUATED_RATING_STATUSES } from '../src/lib/ratingStatus.js';
import { analyzeGrid, compareRating } from './vision-rating.mjs';
import { renderVisionSpriteHeader, restoreVisionSpriteFrames } from './vision-sprite-header.mjs';
import {
  ensureWorkerLogsColumn,
  createWorkerLogger,
  downloadFileWithProgress,
  downloadRawSourceFromOneDrive,
  locateRawSourceOnOneDrive,
  runFFmpegWithProgress,
  formatDurationShort,
} from './worker-utils.js';

const VIDEO_ID = process.env.VIDEO_ID || process.argv[2];
const RAW_FILE_NAME = process.env.RAW_FILE_NAME || process.argv[3] || '';
const USER_RATING = (process.env.USER_RATING || 'auto').trim().toLowerCase();
const AUTO_APPLY = (process.env.AUTO_APPLY || 'true').trim().toLowerCase() !== 'false';
const GEMINI_MODEL_NAME = (
  process.env.GEMINI_MODEL_NAME ||
  process.env.AI_MODEL ||
  'gemini-3.5-flash-lite'
).replace(/['"]/g, '').trim();

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const AZURE_TENANT_ID = (process.env.AZURE_TENANT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_ID = (process.env.AZURE_CLIENT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_SECRET = (process.env.AZURE_CLIENT_SECRET || '').replace(/['"]/g, '').trim();
let ONEDRIVE_USER_ID = (process.env.ONEDRIVE_USER_ID || '').replace(/['"]/g, '').trim();
ONEDRIVE_USER_ID = ONEDRIVE_USER_ID.replace('@donuttll40.', '@donutll40.');

if (!VIDEO_ID) {
  console.error('❌ Missing required parameter: VIDEO_ID');
  process.exit(1);
}

if (!DATABASE_URL || !AZURE_TENANT_ID || !AZURE_CLIENT_ID || !AZURE_CLIENT_SECRET || !ONEDRIVE_USER_ID) {
  console.error('❌ Missing required database or OneDrive environment secrets.');
  process.exit(1);
}

const sql = neon(DATABASE_URL);

async function ensureSpriteRatingColumns() {
  try {
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS sprite_status VARCHAR(50) DEFAULT 'waiting';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS sprite_preview_url TEXT DEFAULT '';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS content_rating VARCHAR(50) DEFAULT 'all';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS user_selected_rating VARCHAR(50) DEFAULT 'all';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS ai_suggested_rating VARCHAR(50) DEFAULT '';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS rating_check_status VARCHAR(50) DEFAULT 'pending';`;
    await sql`ALTER TABLE videos ADD COLUMN IF NOT EXISTS vision_analysis JSONB;`;
  } catch (err) {
    console.warn('[Schema check warning]:', err.message);
  }
}

async function fetchWithRetry(url, options = {}, retries = 4, delay = 2000) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(120000),
      });
      if ((res.status === 429 || res.status === 503 || res.status === 504) && i < retries - 1) {
        await new Promise((r) => setTimeout(r, delay));
        delay *= 1.5;
        continue;
      }
      return res;
    } catch (err) {
      if (i === retries - 1) throw err;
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

  if (!res.ok) throw new Error(`Failed to obtain Graph token (${res.status})`);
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
  if (checkRes.ok) return (await checkRes.json()).id;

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
  if (!createFolder.ok) throw new Error(`Failed to create stream folder (${createFolder.status})`);
  return (await createFolder.json()).id;
}

async function uploadFileToOneDrive(driveId, folderId, fileName, filePath, contentType = 'image/jpeg') {
  const token = await getGraphToken();
  const fileBuffer = await fs.promises.readFile(filePath);
  const url = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`;
  const res = await fetchWithRetry(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Length': fileBuffer.length.toString(),
      'Content-Type': contentType,
    },
    body: fileBuffer,
  });
  if (!res.ok) throw new Error(`Failed to upload ${fileName} (${res.status})`);
  return await res.json();
}

function parseFrameRate(rate) {
  const [frames, seconds = 1] = String(rate ?? '').split('/').map(Number);
  const fps = frames / seconds;
  return Number.isFinite(fps) && fps > 0 ? fps : 0;
}

function probeVideoMetadata(videoPath) {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', [
      '-v', 'error',
      '-select_streams', 'V:0',
      '-show_entries', 'format=duration:stream=width,height,avg_frame_rate,r_frame_rate,duration:stream_side_data=rotation:stream_tags=rotate',
      '-of', 'json',
      videoPath,
    ]);
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.resume();
    proc.on('close', () => {
      try {
        const parsed = JSON.parse(out);
        const stream = parsed.streams?.[0] || {};
        const rotation = Number(stream.side_data_list?.find((entry) => entry.rotation != null)?.rotation ?? stream.tags?.rotate);
        const rotated = Math.abs(rotation % 180) === 90;
        resolve({
          width: Number(rotated ? stream.height : stream.width) || 0,
          height: Number(rotated ? stream.width : stream.height) || 0,
          fps: parseFrameRate(stream.avg_frame_rate) || parseFrameRate(stream.r_frame_rate),
          duration: Number(parsed.format?.duration) || Number(stream.duration) || 0,
        });
      } catch {
        resolve({});
      }
    });
    proc.on('error', () => resolve({}));
  });
}

function runQuickFFmpeg(args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGKILL'); } catch (_) {}
        reject(new Error(`FFmpeg tile extraction timed out (${Math.round(timeoutMs / 1000)}s)`));
      }
    }, timeoutMs);

    proc.stderr.on('data', (d) => {
      if (stderr.length < 2000) stderr += d.toString();
    });
    proc.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    proc.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}`));
      }
    });
  });
}

async function extractSpriteGridFastSeek({
  localVideoPath,
  framesPath,
  tempDir,
  duration,
  useAmbientFill,
  cols = 5,
  rows = 5,
  logger,
}) {
  const totalTiles = cols * rows;
  const stepSec = Math.max(0.5, duration / totalTiles);
  const tilesDir = path.join(tempDir, 'sprite_tiles');
  fs.mkdirSync(tilesDir, { recursive: true });

  const tileFilter = useAmbientFill
    ? '[0:V:0]setsar=1,split=2[bg_src][fg_src];[bg_src]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,gblur=sigma=18,eq=brightness=-0.22:saturation=0.85[bg];[fg_src]scale=320:180:force_original_aspect_ratio=decrease,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1'
    : 'scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1';

  const jobs = Array.from({ length: totalTiles }, (_, idx) => {
    const rawSec = (idx + 0.5) * (duration / totalTiles);
    const seekSec = Number(Math.min(Math.max(0, rawSec), Math.max(0, duration - 0.15)).toFixed(3));
    return {
      idx,
      seekSec,
      tilePath: path.join(tilesDir, `tile_${String(idx).padStart(2, '0')}.jpg`),
    };
  });

  const concurrency = Math.max(1, Math.min(4, os.cpus()?.length || 4, totalTiles));
  const startMs = Date.now();
  let completedCount = 0;
  let lastDbLogMs = 0;
  let nextJobIdx = 0;

  await logger.log(
    `📐 เตรียมสกัดภาพ Sprite ทั้งหมด ${totalTiles} ภาพ (กริด ${cols}×${rows} • ช่วงห่างทุก ${formatDurationShort(stepSec)} • ${concurrency} เธรดขนาน)...`,
    { toDb: true }
  );

  const extractSingleTile = async ({ seekSec, tilePath }) => {
    const attempts = [
      ['-ss', String(seekSec)],
      ['-ss', String(Math.max(0, Number((seekSec - 2).toFixed(3))))],
      ['-sseof', '-1'],
      ['-ss', '0'],
    ];
    let lastErr = null;
    for (const seekArgs of attempts) {
      try {
        await runQuickFFmpeg([
          '-y', '-v', 'error',
          ...seekArgs,
          '-i', localVideoPath,
          ...(useAmbientFill
            ? ['-filter_complex', tileFilter]
            : ['-map', '0:V:0', '-vf', tileFilter]),
          '-frames:v', '1',
          '-update', '1',
          '-q:v', '2',
          tilePath,
        ]);
        if (fs.existsSync(tilePath) && fs.statSync(tilePath).size > 0) {
          return;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error(`ไม่สามารถสกัดภาพที่ตำแหน่ง ${formatDurationShort(seekSec)}`);
  };

  try {
    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const current = nextJobIdx++;
        if (current >= jobs.length) break;
        const job = jobs[current];
        await extractSingleTile(job);

        completedCount += 1;
        const now = Date.now();
        const pct = Math.round((completedCount / totalTiles) * 100);
        const elapsedSec = Math.max(0.1, (now - startMs) / 1000);
        const avgPerTile = elapsedSec / completedCount;
        const etaSec = Math.round(avgPerTile * (totalTiles - completedCount));
        const shouldPushDb =
          completedCount === 1 ||
          completedCount === totalTiles ||
          completedCount % 5 === 0 ||
          now - lastDbLogMs >= 3000;
        if (shouldPushDb) lastDbLogMs = now;

        const etaSuffix = etaSec > 0 && completedCount < totalTiles ? ` • เหลือ ~${etaSec}s` : '';
        await logger.log(
          `📸 สกัดภาพ Sprite: ได้แล้ว ${completedCount}/${totalTiles} ภาพ (${pct}% • ช่อง #${job.idx + 1} @ ${formatDurationShort(job.seekSec)}${etaSuffix})`,
          { toDb: shouldPushDb }
        );
      }
    });

    await Promise.all(workers);

    await runQuickFFmpeg([
      '-y', '-v', 'error',
      '-start_number', '0',
      '-i', path.join(tilesDir, 'tile_%02d.jpg'),
      '-vf', `tile=${cols}x${rows}`,
      '-frames:v', '1',
      '-update', '1',
      '-q:v', '2',
      framesPath,
    ]);

    const totalSec = ((Date.now() - startMs) / 1000).toFixed(1);
    await logger.log(
      `🧩 ประกอบกริด Sprite ${cols}×${rows} ครบทั้งหมด ${totalTiles}/${totalTiles} ภาพ (${cols * 320}×${rows * 180}) เสร็จใน ${totalSec}s`,
      { level: 'success', toDb: true }
    );
  } finally {
    try {
      if (fs.existsSync(tilesDir)) fs.rmSync(tilesDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

async function main() {
  const vidNum = Number(VIDEO_ID);
  const tempDir = path.resolve('./temp_sprite_rating', String(vidNum));
  fs.mkdirSync(tempDir, { recursive: true });
  const logger = createWorkerLogger(sql, vidNum, 'rating', 'Sprite & Rating');

  try {
    await ensureSpriteRatingColumns();
    await ensureWorkerLogsColumn(sql);
    await logger.log(`🛡️ เริ่ม Worker #2 (Sprite 5x5 + Gemini Vision Rating) สำหรับ Video #${vidNum} | โมเดล: ${GEMINI_MODEL_NAME}`);

    const rows = await sql`
      SELECT id, title, raw_file_name, duration, resolution, fps, file_size_bytes, content_rating, user_selected_rating
      FROM videos
      WHERE id = ${vidNum}
      LIMIT 1;
    `;
    if (!rows || rows.length === 0) {
      throw new Error(`ไม่พบวิดีโอ ID #${vidNum} ในฐานข้อมูล`);
    }

    const video = rows[0];
    const activeRawName = RAW_FILE_NAME || video.raw_file_name;
    const selectedRating =
      USER_RATING && USER_RATING !== 'auto'
        ? USER_RATING
        : video.user_selected_rating || video.content_rating || 'auto';
    const effectiveUserRating = ['restricted', 'nsfw'].includes(selectedRating) ? 'mature' : selectedRating;

    const claimedRating = await sql`
      UPDATE videos
      SET sprite_status = 'generating',
          rating_check_status = 'analyzing',
          updated_at = NOW()
      WHERE id = ${vidNum}
        AND NOT (COALESCE(rating_check_status, '') = ANY(${EVALUATED_RATING_STATUSES}::text[]))
      RETURNING id;
    `;
    if (!claimedRating.length) {
      await logger.log('ℹ️ ประเมินเรตแล้วและล็อกการแก้ไข');
      return;
    }
    await logger.log(`⚙️ ตั้งค่าเรตเริ่มต้น: ${effectiveUserRating} | ต้นฉบับ OneDrive: ${activeRawName || '(ไม่มี — ใช้ภาพในสตรีม)'}`);

    await logger.log('🔑 กำลังขอ Access Token จาก Microsoft Graph และตรวจสอบโฟลเดอร์ OneDrive...');
    const token = await getGraphToken();
    const driveId = await getUserDriveId();
    const streamFolderId = await ensureStreamFolder(driveId, vidNum);

    const framesPath = path.join(tempDir, 'vision_sprite_frames.jpg');
    const gridHighPath = path.join(tempDir, 'vision_sprite_grid.jpg');
    const gridCompactPath = path.join(tempDir, 'vision_sprite_preview.jpg');
    const header = {
      title: video.title,
      resolution: video.resolution,
      fps: Number(video.fps),
      sizeBytes: Number(video.file_size_bytes),
      duration: Number(video.duration),
    };

    // 1. Check if raw video (single file or multi-part folder) exists in /raw/{activeRawName}
    let rawSource = null;
    if (activeRawName) {
      try {
        rawSource = await locateRawSourceOnOneDrive(token, driveId, activeRawName);
      } catch (err) {
        await logger.log(`ℹ️ อ่านไฟล์ดิบ /raw/${activeRawName} ไม่สำเร็จ (${err.message}) — จะใช้ Sprite Sheet ที่มีอยู่แทน`, { level: 'warn' });
      }
      if (!rawSource) {
        await logger.log(`ℹ️ ไม่พบไฟล์ดิบ /raw/${activeRawName} — จะใช้ Sprite Sheet ที่มีอยู่แทน`, { level: 'warn' });
      }
    }

    if (rawSource) {
      const localVideoPath = path.join(tempDir, 'input_video.mp4');
      await downloadRawSourceFromOneDrive(rawSource, localVideoPath, {
        label: `วิดีโอต้นฉบับ (${activeRawName})`,
        logger,
        stallTimeoutMs: 90000,
      });

      const source = await probeVideoMetadata(localVideoPath);
      header.duration = source.duration || header.duration;
      header.fps = source.fps || header.fps;
      header.sizeBytes = fs.statSync(localVideoPath).size || rawSource.totalBytes || header.sizeBytes;
      const hasDimensions = source.width > 0 && source.height > 0;
      if (hasDimensions) {
        header.resolution = `${source.width}×${source.height}`;
      }
      const duration = header.duration > 0 ? header.duration : 60;
      const stepSec = Math.max(0.5, duration / 25);
      const useAmbientFill = hasDimensions && Math.abs(source.width / source.height - (16 / 9)) > 0.08;
      const dimensionsLabel = hasDimensions ? ` (${header.resolution})` : '';
      await logger.log(`📐 ความยาววิดีโอ ${formatDurationShort(duration)}${dimensionsLabel} -> กำลังสร้าง Sprite Sheet 5×5 (ทั้งหมด 25 ภาพ • ดึงทุก ${stepSec.toFixed(1)}s)...`);

      // High-detail 5x5 grid (320x180 per tile = 1600x900) for Gemini Vision
      // Fast input-seek per tile (parallel across CPU cores) with live X/25 frame progress;
      // falls back to sequential filter pass only if fast-seek fails on an unusual container.
      try {
        await extractSpriteGridFastSeek({
          localVideoPath,
          framesPath,
          tempDir,
          duration,
          useAmbientFill,
          cols: 5,
          rows: 5,
          logger,
        });
      } catch (fastErr) {
        await logger.log(`⚠️ Fast-seek สกัดภาพสะดุด (${fastErr.message}) — สลับไปโหมดสกัดแบบต่อเนื่อง 25 ภาพ...`, { level: 'warn' });
        const gridFilter = `[0:V:0]fps=1/${stepSec.toFixed(4)},setsar=1,split=2[bg_src][fg_src];[bg_src]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,gblur=sigma=18,eq=brightness=-0.22:saturation=0.85[bg];[fg_src]scale=320:180:force_original_aspect_ratio=decrease,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,tile=5x5`;
        await runFFmpegWithProgress(
          useAmbientFill
            ? [
                '-y', '-i', localVideoPath,
                '-filter_complex', gridFilter,
                '-frames:v', '1',
                '-update', '1',
                '-q:v', '2',
                framesPath,
              ]
            : [
                '-y', '-i', localVideoPath,
                '-map', '0:V:0',
                '-vf', `fps=1/${stepSec.toFixed(4)},scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=5x5`,
                '-frames:v', '1',
                '-update', '1',
                '-q:v', '2',
                framesPath,
              ],
          {
            durationSec: duration,
            stepLabel: 'สร้าง Sprite Grid 5x5 (25 ภาพ • 1600x900)',
            logger,
          }
        );
      }
    } else {
      // Fallback if video is already READY and /raw/ was cleaned up: use sprite_hd_001.jpg or sprite_sd_001.jpg from stream folder
      await logger.log('🔎 กำลังค้นหาไฟล์ Sprite Sheet เดิมจากโฟลเดอร์ /streams...');
      let existingSpriteDl = null;
      let matchedSpriteName = '';
      for (const candidate of ['vision_sprite_grid.jpg', 'sprite_hd_001.jpg', 'sprite_sd_001.jpg', 'poster.jpg']) {
        const spRes = await fetchWithRetry(
          `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${streamFolderId}:/${candidate}?select=id,@microsoft.graph.downloadUrl`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (spRes.ok) {
          const spData = await spRes.json();
          existingSpriteDl = spData['@microsoft.graph.downloadUrl'];
          if (!existingSpriteDl) continue;
          matchedSpriteName = candidate;
          break;
        }
      }
      if (!existingSpriteDl) {
        throw new Error('ไม่พบไฟล์วิดีโอต้นฉบับหรือภาพ Sprite Sheet บน OneDrive');
      }
      const reusedGrid = matchedSpriteName === 'vision_sprite_grid.jpg';
      const downloadPath = reusedGrid ? path.join(tempDir, 'existing_vision_sprite_grid.jpg') : framesPath;
      await downloadFileWithProgress(existingSpriteDl, downloadPath, {
        label: `ภาพ Sprite เดิม (${matchedSpriteName})`,
        logger,
      });
      if (reusedGrid) {
        await restoreVisionSpriteFrames(downloadPath, framesPath);
      }
    }

    let publishedGridPath = gridHighPath;
    try {
      await renderVisionSpriteHeader({ framesPath, gridPath: gridHighPath, previewPath: gridCompactPath, ...header });
    } catch (error) {
      await logger.log(`⚠️ สร้างหัวข้อมูล Sprite ไม่สำเร็จ จะใช้ภาพเฟรมเดิม: ${error.message}`, { level: 'warn' });
      publishedGridPath = framesPath;
      await runFFmpegWithProgress(
        ['-y', '-i', framesPath, '-vf', "scale='min(960,iw)':-2,setsar=1", '-frames:v', '1', '-update', '1', '-q:v', '4', gridCompactPath],
        { stepLabel: 'ย่อ Sprite Preview (960px)', logger }
      );
    }

    // 2. Upload vision_sprite_grid.jpg to OneDrive & save preview data URL in DB
    const gridStats = fs.statSync(publishedGridPath);
    await logger.log(`⬆️ กำลังอัปโหลด vision_sprite_grid.jpg (${Math.round(gridStats.size / 1024)} KB) ขึ้น OneDrive...`);
    await uploadFileToOneDrive(driveId, streamFolderId, 'vision_sprite_grid.jpg', publishedGridPath, 'image/jpeg');
    const previewBase64 = `data:image/jpeg;base64,${(await fs.promises.readFile(gridCompactPath)).toString('base64')}`;

    await sql`
      UPDATE videos
      SET sprite_status = 'ready',
          sprite_preview_url = ${previewBase64},
          updated_at = NOW()
      WHERE id = ${vidNum};
    `;
    await logger.log('✅ สร้าง & อัปโหลด Sprite Sheet 5x5 สำเร็จแล้ว กำลังเริ่มตรวจสอบเนื้อหาด้วย AI', { level: 'success' });

    // 3. Send Sprite Sheet Grid to Gemini Vision AI for Content Rating Verification
    const visionResult = await analyzeGrid(await fs.promises.readFile(framesPath), fetchWithRetry, logger);

    const fullAnalysis = compareRating(visionResult, effectiveUserRating, {
      auto: USER_RATING === 'auto', autoApply: AUTO_APPLY, previousRating: video.content_rating,
    });
    const { finalAppliedRating: finalRating, verificationStatus } = fullAnalysis;

    await sql`
      UPDATE videos
      SET sprite_status = 'ready',
          content_rating = ${finalRating},
          ai_suggested_rating = ${visionResult.suggestedRating},
          rating_check_status = ${verificationStatus},
          vision_analysis = ${JSON.stringify(fullAnalysis)}::jsonb,
          updated_at = NOW()
      WHERE id = ${vidNum}
        AND NOT (COALESCE(rating_check_status, '') = ANY(${EVALUATED_RATING_STATUSES}::text[]));
    `;

    await logger.log(
      `🎉 จัดเรตเนื้อหาด้วย Gemini Vision สำเร็จ: ${verificationStatus} -> เรตสุดท้าย "${finalRating}" (หมวด ${visionResult.recommendedCategory || 'general'})`,
      { level: 'success' }
    );
  } catch (err) {
    console.error('❌ [Sprite & Content Rating Worker Error]:', err);
    await logger.log(`❌ ตรวจสอบเรต & Sprite Sheet ล้มเหลว: ${err.message}`, { level: 'error' }).catch(() => {});
    try {
      await sql`
        UPDATE videos
        SET sprite_status = CASE WHEN sprite_status = 'ready' THEN 'ready' ELSE 'failed' END,
            rating_check_status = 'failed',
            updated_at = NOW()
        WHERE id = ${vidNum}
          AND NOT (COALESCE(rating_check_status, '') = ANY(${EVALUATED_RATING_STATUSES}::text[]));
      `;
    } catch (_) {}
    process.exit(1);
  } finally {
    try {
      if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

// Explicit operator recheck only. Never reset a completed rating to "pending":
// readers keep the prior decision until a complete replacement is available.
async function recheckReady(id) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('Expected a single numeric video ID');
  const [video] = await sql`
    SELECT id, onedrive_folder_id, content_rating, user_selected_rating, rating_check_status,
           vision_analysis::text AS prior
    FROM videos WHERE id = ${id} AND status = 'READY' AND sprite_status = 'ready'
      AND rating_check_status = ANY(${EVALUATED_RATING_STATUSES}::text[])
  `;
  if (!video?.onedrive_folder_id || !video.prior) throw Error('No completed rating or grid folder');
  const token = await getGraphToken();
  const drive = encodeURIComponent(await getUserDriveId());
  const folder = encodeURIComponent(video.onedrive_folder_id);
  const grid = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/drives/${drive}/items/${folder}:/vision_sprite_grid.jpg:/content`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  if (!grid.ok) throw Error('Vision grid HTTP ' + grid.status);
  const image = Buffer.from(await grid.arrayBuffer());
  if (image[0] !== 255 || image[1] !== 216) throw Error('Invalid vision grid');
  const analysis = await analyzeGrid(image, fetchWithRetry);
  const result = compareRating(analysis, video.user_selected_rating, {
    previousRating: video.content_rating, autoApply: false,
    auto: video.rating_check_status === 'AI_AUTO_SELECTED',
  });
  const prior = JSON.parse(video.prior);
  result.previousDecision = {
    rating: video.content_rating, status: video.rating_check_status,
    contentWarnings: prior.contentWarnings, analyzedAt: prior.analyzedAt,
  };
  const [saved] = await sql`
    UPDATE videos SET content_rating = ${result.finalAppliedRating},
      ai_suggested_rating = ${analysis.suggestedRating},
      rating_check_status = ${result.verificationStatus},
      vision_analysis = ${JSON.stringify(result)}::jsonb, updated_at = NOW()
    WHERE id = ${id} AND status = 'READY' AND sprite_status = 'ready'
      AND onedrive_folder_id = ${video.onedrive_folder_id}
      AND rating_check_status = ${video.rating_check_status}
      AND user_selected_rating IS NOT DISTINCT FROM ${video.user_selected_rating}
      AND content_rating = ${video.content_rating}
      AND vision_analysis::jsonb = ${video.prior}::jsonb
    RETURNING id, content_rating, rating_check_status
  `;
  if (!saved) throw Error('Concurrent rating change, kept newer decision');
  console.log(saved, analysis.contentWarnings, { review: analysis.needsReview, reviewed: analysis.reviewed });
}

if (process.argv[3] === '--recheck-ready') {
  recheckReady(Number(process.argv[2])).catch(error => {
    console.error('Recheck stopped:', error.code || error.message.replace(/https?:\/\/\S+/g, '[URL]').slice(0, 180));
    process.exitCode = 1;
  });
} else {
  main();
}
