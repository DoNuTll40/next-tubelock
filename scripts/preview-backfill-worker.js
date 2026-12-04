/**
 * TubeLock Hover Preview Reel Backfill Worker (`preview.mp4`)
 *
 * Generates real moving-video `preview.mp4` highlight reels for existing READY videos
 * directly from their 360p/480p/144p HLS segments on OneDrive — NO `/raw/` file needed!
 * Downloads only the 8–12 exact segments (~2.5 MB total per video), cuts 1.5–1.8s clips
 * across 6% -> 92% of the video, concatenates with `+faststart`, and uploads `preview.mp4`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { neon } from '@neondatabase/serverless';
import {
  computePreviewDimensions,
  computePreviewReelPlan,
  PREVIEW_FILE_NAME,
  PREVIEW_FPS,
} from '../src/lib/previewReel.mjs';

const TARGET_VIDEO_ID = (process.env.VIDEO_ID || process.argv[2] || '').trim();
const BATCH_LIMIT = Math.max(1, Math.min(200, Number(process.env.LIMIT || 30) || 30));
const FORCE_REBUILD = (process.env.FORCE || 'false').trim().toLowerCase() === 'true';

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const AZURE_TENANT_ID = (process.env.AZURE_TENANT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_ID = (process.env.AZURE_CLIENT_ID || '').replace(/['"]/g, '').trim();
const AZURE_CLIENT_SECRET = (process.env.AZURE_CLIENT_SECRET || '').replace(/['"]/g, '').trim();
let ONEDRIVE_USER_ID = (process.env.ONEDRIVE_USER_ID || '').replace(/['"]/g, '').trim();
ONEDRIVE_USER_ID = ONEDRIVE_USER_ID.replace('@donuttll40.', '@donutll40.');

if (!DATABASE_URL || !AZURE_TENANT_ID || !AZURE_CLIENT_ID || !AZURE_CLIENT_SECRET || !ONEDRIVE_USER_ID) {
  console.error('❌ Missing required DATABASE_URL or OneDrive Azure secrets.');
  process.exit(1);
}

const sql = neon(DATABASE_URL);
let cachedToken = null;
let tokenExpiresAt = 0;

async function fetchWithRetry(url, options = {}, retries = 4, delayMs = 1500) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) });
      if ((res.status === 429 || res.status === 503 || res.status === 504) && i < retries - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
        delayMs *= 1.6;
        continue;
      }
      return res;
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs *= 1.6;
    }
  }
}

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
  if (!res.ok) throw new Error(`Failed to get Graph token (${res.status})`);
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = now + (data.expires_in || 3600) * 1000;
  return cachedToken;
}

async function getDriveId() {
  const token = await getGraphToken();
  const res = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(ONEDRIVE_USER_ID)}/drive`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Failed to get OneDrive drive ID (${res.status})`);
  return (await res.json()).id;
}

async function listFolderItems(driveId, folderId, folderName) {
  const token = await getGraphToken();
  let url = folderId
    ? `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(folderId)}/children?$top=500`
    : `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/streams/${encodeURIComponent(folderName)}:/children?$top=500`;
  const map = new Map();
  let resolvedFolderId = folderId || null;

  if (!resolvedFolderId) {
    const folderRes = await fetchWithRetry(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/streams/${encodeURIComponent(folderName)}?select=id`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!folderRes.ok) return null;
    resolvedFolderId = (await folderRes.json()).id;
  }

  while (url) {
    const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const data = await res.json();
    for (const item of data.value || []) {
      if (item.name) {
        map.set(item.name.toLowerCase(), {
          id: item.id,
          name: item.name,
          size: Number(item.size || 0),
          downloadUrl: item['@microsoft.graph.downloadUrl'] || null,
        });
      }
    }
    url = data['@odata.nextLink'] || null;
  }
  return { folderId: resolvedFolderId, items: map };
}

function parseHlsPlaylist(m3u8Text) {
  const lines = String(m3u8Text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let initUri = null;
  const segments = [];
  let pendingDur = 0;
  let timeline = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m) initUri = m[1].replace(/^\.?\//, '');
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      pendingDur = parseFloat(line.slice(8).split(',')[0]) || 0;
      continue;
    }
    if (line.startsWith('#')) continue;
    const dur = pendingDur > 0 ? pendingDur : 4;
    segments.push({
      name: line.replace(/^\.?\//, ''),
      start: timeline,
      duration: dur,
    });
    timeline += dur;
    pendingDur = 0;
  }

  return { initUri, segments, totalDuration: timeline };
}

function runFFmpeg(args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errText = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGKILL'); } catch (_) {}
        reject(new Error(`ffmpeg timeout (${Math.round(timeoutMs / 1000)}s)`));
      }
    }, timeoutMs);
    proc.stderr.on('data', (d) => { if (errText.length < 1500) errText += d.toString(); });
    proc.on('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
    proc.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(errText.trim() || `ffmpeg exited ${code}`));
      }
    });
  });
}

function probeSize(filePath) {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', filePath]);
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.on('close', () => {
      const [w, h] = out.trim().split(',').map(Number);
      resolve({ width: w > 0 ? w : 480, height: h > 0 ? h : 270 });
    });
    proc.on('error', () => resolve({ width: 480, height: 270 }));
  });
}

async function downloadToFile(url, destPath) {
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.promises.writeFile(destPath, buf);
}

async function uploadSmallFile(driveId, folderId, fileName, filePath) {
  const token = await getGraphToken();
  const data = await fs.promises.readFile(filePath);
  const res = await fetchWithRetry(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(folderId)}:/${encodeURIComponent(fileName)}:/content`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(data.length),
      },
      body: data,
    }
  );
  if (!res.ok) throw new Error(`Upload failed (${res.status}): ${await res.text().catch(() => '')}`);
}

async function processVideo(driveId, video) {
  const folderName = `stream_vid_${video.id}`;
  const listing = await listFolderItems(driveId, video.onedrive_folder_id, folderName);
  if (!listing) {
    console.log(`⏭️  #${video.id}: stream folder not found on OneDrive`);
    return 'skipped';
  }

  if (!FORCE_REBUILD && listing.items.has(PREVIEW_FILE_NAME)) {
    console.log(`✅ #${video.id}: ${PREVIEW_FILE_NAME} already exists — skipping`);
    return 'exists';
  }

  const preferredPlaylists = ['360p.m3u8', '480p.m3u8', '144p.m3u8', '720p.m3u8'];
  const playlistItem = preferredPlaylists
    .map((name) => listing.items.get(name))
    .find((item) => item?.downloadUrl);

  if (!playlistItem) {
    console.log(`⏭️  #${video.id}: no SDR HLS playlist found (360p/480p/144p/720p)`);
    return 'skipped';
  }

  const m3u8Res = await fetchWithRetry(playlistItem.downloadUrl);
  if (!m3u8Res.ok) throw new Error(`Unable to fetch ${playlistItem.name} (${m3u8Res.status})`);
  const { initUri, segments, totalDuration } = parseHlsPlaylist(await m3u8Res.text());
  if (!segments.length || totalDuration <= 1) {
    console.log(`⏭️  #${video.id}: empty playlist`);
    return 'skipped';
  }

  const plan = computePreviewReelPlan(totalDuration);
  if (!plan || !plan.starts.length) return 'skipped';

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `tl-preview-${video.id}-`));
  try {
    let initBuffer = null;
    if (initUri) {
      const initItem = listing.items.get(initUri.toLowerCase());
      if (initItem?.downloadUrl) {
        const initRes = await fetchWithRetry(initItem.downloadUrl);
        if (initRes.ok) initBuffer = Buffer.from(await initRes.arrayBuffer());
      }
    }

    const picked = [];
    for (const targetSec of plan.starts) {
      let seg = segments.find((s) => targetSec >= s.start && targetSec < s.start + s.duration);
      if (!seg) seg = segments[segments.length - 1];
      const segItem = listing.items.get(seg.name.toLowerCase());
      if (!segItem?.downloadUrl) continue;
      picked.push({
        targetSec,
        offsetInSeg: Math.max(0, Math.min(Math.max(0, seg.duration - plan.clipDurationSec), targetSec - seg.start)),
        segItem,
      });
    }
    if (!picked.length) return 'skipped';

    const startMs = Date.now();
    // Download all picked segments in parallel (deduplicating identical segments)
    const segFileMap = new Map();
    const uniqueItems = Array.from(new Map(picked.map((p) => [p.segItem.name, p.segItem])).values());
    await Promise.all(
      uniqueItems.map(async (item, idx) => {
        const ext = path.extname(item.name) || '.ts';
        const segPath = path.join(workDir, `seg_${idx}${ext}`);
        await downloadToFile(item.downloadUrl, segPath);
        if (initBuffer && ext.toLowerCase() === '.m4s') {
          const combinedPath = path.join(workDir, `seg_${idx}.mp4`);
          const segBuf = await fs.promises.readFile(segPath);
          await fs.promises.writeFile(combinedPath, Buffer.concat([initBuffer, segBuf]));
          segFileMap.set(item.name, combinedPath);
        } else {
          segFileMap.set(item.name, segPath);
        }
      })
    );

    const firstInput = segFileMap.get(picked[0].segItem.name);
    const probed = await probeSize(firstInput);
    const { width, height } = computePreviewDimensions(probed.width, probed.height);
    const scaleChain = `fps=${PREVIEW_FPS},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;

    const clipPaths = [];
    const concurrency = Math.max(1, Math.min(4, os.cpus()?.length || 4));
    let cursor = 0;
    const results = new Array(picked.length).fill(null);

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < picked.length) {
          const idx = cursor++;
          const { offsetInSeg, segItem } = picked[idx];
          const inputPath = segFileMap.get(segItem.name);
          const outClip = path.join(workDir, `clip_${String(idx).padStart(2, '0')}.mp4`);
          try {
            await runFFmpeg([
              '-y', '-v', 'error',
              '-ss', String(Number(offsetInSeg.toFixed(2))),
              '-t', String(plan.clipDurationSec),
              '-i', inputPath,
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
              outClip,
            ]);
            if (fs.existsSync(outClip) && fs.statSync(outClip).size > 0) {
              results[idx] = outClip;
            }
          } catch (clipErr) {
            console.warn(`   ⚠️ #${video.id} clip #${idx + 1} skipped: ${clipErr.message}`);
          }
        }
      })
    );

    for (const p of results) if (p) clipPaths.push(p);
    if (!clipPaths.length) return 'failed';

    const previewPath = path.join(workDir, PREVIEW_FILE_NAME);
    if (clipPaths.length === 1) {
      await runFFmpeg(['-y', '-v', 'error', '-i', clipPaths[0], '-c', 'copy', '-movflags', '+faststart', previewPath]);
    } else {
      const listPath = path.join(workDir, 'concat.txt');
      fs.writeFileSync(listPath, clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
      await runFFmpeg(['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', '-movflags', '+faststart', previewPath]);
    }

    const stat = fs.statSync(previewPath);
    await uploadSmallFile(driveId, listing.folderId, PREVIEW_FILE_NAME, previewPath);
    const sec = ((Date.now() - startMs) / 1000).toFixed(1);
    console.log(
      `🎞️  #${video.id} (${video.title?.slice(0, 40)}): uploaded ${PREVIEW_FILE_NAME} (${clipPaths.length} clips • ${(stat.size / 1024).toFixed(0)} KB • ${width}×${height} in ${sec}s)`
    );
    return 'created';
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const driveId = await getDriveId();
  const rows = TARGET_VIDEO_ID && /^\d+$/.test(TARGET_VIDEO_ID)
    ? await sql`
        SELECT id, title, onedrive_folder_id, duration
        FROM videos
        WHERE id = ${Number(TARGET_VIDEO_ID)} AND (status = 'READY' OR status IS NULL)
        LIMIT 1;
      `
    : await sql`
        SELECT id, title, onedrive_folder_id, duration
        FROM videos
        WHERE (status = 'READY' OR status IS NULL)
        ORDER BY id DESC
        LIMIT ${BATCH_LIMIT};
      `;

  console.log(`🚀 Hover Preview Backfill: scanning ${rows.length} READY video(s) (force=${FORCE_REBUILD})...`);
  const summary = { created: 0, exists: 0, skipped: 0, failed: 0 };

  for (const row of rows) {
    try {
      const outcome = await processVideo(driveId, row);
      summary[outcome] = (summary[outcome] || 0) + 1;
    } catch (err) {
      summary.failed += 1;
      console.error(`❌ #${row.id} failed:`, err.message);
    }
  }

  console.log('🏁 Backfill complete:', summary);
}

main().catch((err) => {
  console.error('❌ Preview backfill crashed:', err);
  process.exit(1);
});
