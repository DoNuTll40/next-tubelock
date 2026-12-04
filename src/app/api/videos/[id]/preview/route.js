import { getSessionUserId, isAdmin } from '@/lib/access';
import { getDb } from '@/lib/db';
import { resolveServerMaturePreference } from '@/lib/matureAccess';
import { getGraphToken, getUserDriveId } from '@/lib/onedriveServer';
import {
  PREVIEW_FILE_NAME,
  buildHlsHighlightPlaylist,
  parseHlsHighlightPlan,
  selectPreviewHlsPlaylistFromMap,
  selectPreviewHlsPlaylistItem,
} from '@/lib/previewReel.mjs';
import { isMatureVideo } from '@/lib/videoUtils';
import {
  assetCache,
  decompressSourceCache,
  isTempauthValid,
  sourceCache,
  wrapWithWorkerCache,
} from '@/lib/videoSourceService';
import { canViewVideo } from '@/lib/videoVisibility';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const BASE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const POSITIVE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_TTL_MS = 3 * 60 * 1000;
const MIN_TEMPAUTH_REMAINING_MS = 5 * 60 * 1000;

const previewInFlight =
  globalThis.__tubelock_preview_inflight || (globalThis.__tubelock_preview_inflight = new Map());

function makeHeaders(t0, path) {
  return {
    ...BASE_HEADERS,
    'Server-Timing': `total;dur=${(performance.now() - t0).toFixed(1)}, path;desc="${path}"`,
  };
}

function respondPreview(payload, { asJson = false, headers = BASE_HEADERS } = {}) {
  if (asJson) {
    return Response.json(payload, { status: 200, headers });
  }
  if (payload?.available && payload.mode === 'mp4' && payload.url) {
    return new Response(null, { status: 307, headers: { ...headers, Location: payload.url } });
  }
  return Response.json({ error: 'Preview not found' }, { status: 404, headers });
}

function buildLookupMapFromItems(items = []) {
  const map = new Map();
  for (const item of items) {
    if (!item?.name || !item?.downloadUrl) continue;
    const clean = item.name.replace(/^\.?\//, '');
    const lower = clean.toLowerCase();
    map.set(item.name, item.downloadUrl);
    map.set(clean, item.downloadUrl);
    map.set(lower, item.downloadUrl);
  }
  return map;
}

function buildPreviewFromSourceData(sourceData, duration) {
  if (!sourceData) return null;

  // 1. Direct MP4 video
  if (sourceData.type === 'mp4' && sourceData.url && isTempauthValid(sourceData.url)) {
    return {
      payload: {
        available: true,
        mode: 'direct_mp4',
        url: sourceData.url,
        duration,
      },
      sampleRawUrl: sourceData.url,
    };
  }

  const items = Array.isArray(sourceData.items) ? sourceData.items : [];
  if (items.length === 0) return null;

  // 2. Pre-baked preview.mp4 inside stream folder
  const mp4Item = items.find(
    (item) => item?.name?.toLowerCase() === PREVIEW_FILE_NAME && item?.downloadUrl
  );
  if (mp4Item?.downloadUrl && isTempauthValid(mp4Item.downloadUrl)) {
    return {
      payload: {
        available: true,
        mode: 'mp4',
        url: mp4Item.downloadUrl,
        duration,
      },
      sampleRawUrl: mp4Item.downloadUrl,
    };
  }

  // 3. Build seamless `#EXT-X-DISCONTINUITY` highlight playlist from cached low-res HLS sub-playlist
  const playlistItem = selectPreviewHlsPlaylistItem(items);
  if (!playlistItem?.content) return null;

  const lookup = buildLookupMapFromItems(items);
  let sampleRawUrl = null;
  const resolveUri = (rawUri) => {
    const trimmed = String(rawUri || '').trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    const clean = trimmed.replace(/^\.?\//, '');
    const baseName = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
    const rawUrl =
      lookup.get(trimmed) ||
      lookup.get(clean) ||
      lookup.get(baseName) ||
      lookup.get(clean.toLowerCase()) ||
      lookup.get(baseName.toLowerCase());
    if (!rawUrl || !isTempauthValid(rawUrl)) return null;
    if (!sampleRawUrl) sampleRawUrl = rawUrl;
    return wrapWithWorkerCache(baseName, rawUrl);
  };

  const built = buildHlsHighlightPlaylist(playlistItem.content, resolveUri);
  if (!built?.playlistText) return null;

  return {
    payload: {
      available: true,
      mode: 'hls',
      playlistText: built.playlistText,
      segmentCount: built.segmentCount,
      segmentDurations: built.segmentDurations,
      totalDurationSec: built.totalDurationSec,
      duration,
    },
    sampleRawUrl,
  };
}

/**
 * Single Microsoft Graph JSON $batch request for up to 20 files in an HLS folder (~350ms).
 * Avoids slow paginated folder listings across thousands of HLS segments.
 */
async function fetchBatchFolderFiles(token, driveId, folderId, fileNames) {
  const uniqueNames = Array.from(
    new Set((fileNames || []).map((n) => String(n || '').replace(/^\.?\//, '')).filter(Boolean))
  ).slice(0, 20);
  if (uniqueNames.length === 0) return new Map();

  const requests = uniqueNames.map((name, idx) => {
    const encodedPath = name.split('/').map(encodeURIComponent).join('/');
    return {
      id: String(idx + 1),
      method: 'GET',
      url: `/drives/${driveId}/items/${folderId}:/${encodedPath}:?select=id,name,@microsoft.graph.downloadUrl`,
    };
  });

  const res = await fetch('https://graph.microsoft.com/v1.0/$batch', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ requests }),
    cache: 'no-store',
  });

  if (!res.ok) return new Map();
  const data = await res.json().catch(() => null);
  const results = new Map();
  if (!Array.isArray(data?.responses)) return results;

  for (const r of data.responses) {
    if (r?.status === 200 && r.body?.['@microsoft.graph.downloadUrl']) {
      const idx = Number(r.id) - 1;
      const reqName = uniqueNames[idx] || r.body.name;
      const dlUrl = r.body['@microsoft.graph.downloadUrl'];
      if (reqName && dlUrl) {
        results.set(reqName, dlUrl);
        results.set(reqName.toLowerCase(), dlUrl);
      }
    }
  }
  return results;
}

async function resolveFolderId(token, driveId, existingFolderId, streamFolderName) {
  if (existingFolderId) return existingFolderId;
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/streams/${encodeURIComponent(streamFolderName)}?select=id`,
    {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    }
  );
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data?.id || null;
}

function resolveStreamFolderName(video, activeVersionId) {
  const playlistPath = video?.vv_master_playlist_path || video?.master_playlist_path || '';
  const match = playlistPath.match(/\/streams\/([^/]+)\//i);
  if (match?.[1]) return match[1];
  return activeVersionId ? `stream_vid_${video.id}_v${activeVersionId}` : `stream_vid_${video.id}`;
}

async function resolvePreviewPayloadUncached(video, duration) {
  const activeVersionId = video.vv_id || null;
  const effectiveSourceType = video.vv_source_type || video.source_type || 'hls';
  const effectiveFolderId = video.vv_onedrive_folder_id || video.onedrive_folder_id || null;
  const effectiveItemId = video.vv_onedrive_item_id || video.onedrive_item_id || null;
  const effectiveSourceCacheBr = video.vv_source_cache_br || video.source_cache_br || null;
  const effectiveM3u8CacheBr = video.vv_m3u8_cache_br || video.m3u8_cache_br || null;
  const streamFolderName = resolveStreamFolderName(video, activeVersionId);

  // Tier 3A: Neon compressed source_cache_br (< 50ms, ZERO OneDrive calls!)
  if (effectiveSourceCacheBr) {
    const decompressed = decompressSourceCache(effectiveSourceCacheBr);
    const built = buildPreviewFromSourceData(decompressed, duration);
    if (built) {
      return { ...built, path: 'db-source-cache' };
    }
  }

  // OneDrive records use 'file' for standalone media, with 'mp4' on legacy rows.
  const isDirectFile = effectiveSourceType === 'file' || effectiveSourceType === 'mp4';
  if (isDirectFile && effectiveItemId && !effectiveFolderId) {
    const token = await getGraphToken();
    const driveId = encodeURIComponent(await getUserDriveId(token));
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(effectiveItemId)}?select=id,@microsoft.graph.downloadUrl`,
      { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
    );
    if (res.ok) {
      const meta = await res.json().catch(() => null);
      const url = meta?.['@microsoft.graph.downloadUrl'];
      if (url) {
        return {
          payload: { available: true, mode: 'direct_mp4', url, duration },
          sampleRawUrl: url,
          path: 'graph-direct-mp4',
        };
      }
    }
    return { payload: { available: false }, sampleRawUrl: null, path: 'missing' };
  }

  const token = await getGraphToken();
  const driveId = encodeURIComponent(await getUserDriveId(token));
  const folderId = await resolveFolderId(token, driveId, effectiveFolderId, streamFolderName);
  if (!folderId) {
    return { payload: { available: false }, sampleRawUrl: null, path: 'no-folder' };
  }

  // Tier 3B: Neon m3u8_cache_br + 1 SINGLE Microsoft Graph $batch for preview.mp4 + 6-8 segments (~350ms!)
  if (effectiveM3u8CacheBr) {
    const m3u8Map = decompressSourceCache(effectiveM3u8CacheBr);
    const selected = selectPreviewHlsPlaylistFromMap(m3u8Map);
    const plan = selected ? parseHlsHighlightPlan(selected.content) : null;

    if (selected && plan && plan.requiredFiles.length > 0) {
      const batchMap = await fetchBatchFolderFiles(token, driveId, folderId, [
        PREVIEW_FILE_NAME,
        ...plan.requiredFiles,
      ]);

      const mp4Url = batchMap.get(PREVIEW_FILE_NAME);
      if (mp4Url) {
        return {
          payload: { available: true, mode: 'mp4', url: mp4Url, duration },
          sampleRawUrl: mp4Url,
          path: 'batch-m3u8-mp4',
        };
      }

      let sampleRawUrl = null;
      const resolveUri = (rawUri) => {
        const clean = String(rawUri || '').trim().replace(/^\.?\//, '');
        const baseName = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
        const rawUrl =
          batchMap.get(clean) ||
          batchMap.get(clean.toLowerCase()) ||
          batchMap.get(baseName) ||
          batchMap.get(baseName.toLowerCase());
        if (!rawUrl) return null;
        if (!sampleRawUrl) sampleRawUrl = rawUrl;
        return wrapWithWorkerCache(baseName, rawUrl);
      };

      const built = buildHlsHighlightPlaylist(selected.content, resolveUri);
      if (built?.playlistText) {
        return {
          payload: {
            available: true,
            mode: 'hls',
            playlistText: built.playlistText,
            segmentCount: built.segmentCount,
            segmentDurations: built.segmentDurations,
            totalDurationSec: built.totalDurationSec,
            duration,
          },
          sampleRawUrl,
          path: 'batch-m3u8-hls',
        };
      }
    }
  }

  // Tier 3C: Cold fallback (no DB cache yet) -> 1 tiny $batch for preview.mp4 + low-res playlists (~350ms)
  const probeFiles = [
    PREVIEW_FILE_NAME,
    '360p.m3u8',
    '480p.m3u8',
    '144p.m3u8',
    '720p.m3u8',
    '1080p.m3u8',
  ];
  const probeMap = await fetchBatchFolderFiles(token, driveId, folderId, probeFiles);
  const coldMp4Url = probeMap.get(PREVIEW_FILE_NAME);
  if (coldMp4Url) {
    return {
      payload: { available: true, mode: 'mp4', url: coldMp4Url, duration },
      sampleRawUrl: coldMp4Url,
      path: 'cold-batch-mp4',
    };
  }

  const chosenPlaylistName = probeFiles.slice(1).find((name) => probeMap.has(name));
  if (!chosenPlaylistName) {
    return { payload: { available: false }, sampleRawUrl: null, path: 'cold-missing' };
  }

  const m3u8Res = await fetch(probeMap.get(chosenPlaylistName), { cache: 'no-store' });
  if (!m3u8Res.ok) {
    return { payload: { available: false }, sampleRawUrl: null, path: 'cold-m3u8-err' };
  }
  const m3u8Text = await m3u8Res.text();
  const plan = parseHlsHighlightPlan(m3u8Text);
  if (!plan || plan.requiredFiles.length === 0) {
    return { payload: { available: false }, sampleRawUrl: null, path: 'cold-empty-plan' };
  }

  const segBatchMap = await fetchBatchFolderFiles(token, driveId, folderId, plan.requiredFiles);
  let sampleRawUrl = null;
  const resolveUri = (rawUri) => {
    const clean = String(rawUri || '').trim().replace(/^\.?\//, '');
    const baseName = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
    const rawUrl =
      segBatchMap.get(clean) ||
      segBatchMap.get(clean.toLowerCase()) ||
      segBatchMap.get(baseName) ||
      segBatchMap.get(baseName.toLowerCase());
    if (!rawUrl) return null;
    if (!sampleRawUrl) sampleRawUrl = rawUrl;
    return wrapWithWorkerCache(baseName, rawUrl);
  };

  const built = buildHlsHighlightPlaylist(m3u8Text, resolveUri);
  if (!built?.playlistText) {
    return { payload: { available: false }, sampleRawUrl: null, path: 'cold-build-fail' };
  }

  return {
    payload: {
      available: true,
      mode: 'hls',
      playlistText: built.playlistText,
      segmentCount: built.segmentCount,
      segmentDurations: built.segmentDurations,
      totalDurationSec: built.totalDurationSec,
      duration,
    },
    sampleRawUrl,
    path: 'cold-batch-hls',
  };
}

export async function GET(request, { params }) {
  const t0 = performance.now();
  const { id } = await params;
  if (!/^\d+$/.test(id) || Number(id) > 2147483647) {
    return Response.json({ error: 'Invalid video ID' }, { status: 400, headers: BASE_HEADERS });
  }

  const numericId = Number(id);
  const searchParams = new URL(request.url).searchParams;
  const asJson = searchParams.get('format') === 'json';
  const unmaskedCard = searchParams.get('unmasked') === '1';
  const forceFresh = searchParams.get('fresh') === '1';

  try {
    const sql = getDb();
    const minExpiry = forceFresh ? Number.MAX_SAFE_INTEGER : Date.now() + MIN_TEMPAUTH_REMAINING_MS;

    const queryWithVersions = () => sql`
      SELECT
        v.id,
        v.onedrive_folder_id,
        v.onedrive_item_id,
        v.master_playlist_path,
        v.source_type,
        v.category,
        v.content_rating,
        v.visibility,
        v.user_id,
        v.duration,
        v.m3u8_cache_br,
        CASE WHEN COALESCE(v.source_cache_expires_at, 0) > ${minExpiry}
          THEN v.source_cache_br ELSE NULL END AS source_cache_br,
        vv.id AS vv_id,
        vv.onedrive_folder_id AS vv_onedrive_folder_id,
        vv.onedrive_item_id AS vv_onedrive_item_id,
        vv.master_playlist_path AS vv_master_playlist_path,
        vv.source_type AS vv_source_type,
        vv.duration AS vv_duration,
        vv.m3u8_cache_br AS vv_m3u8_cache_br,
        CASE WHEN vv.id IS NOT NULL AND COALESCE(vv.source_cache_expires_at, 0) > ${minExpiry}
          THEN vv.source_cache_br ELSE NULL END AS vv_source_cache_br
      FROM videos v
      LEFT JOIN LATERAL (
        SELECT *
        FROM video_versions ver
        WHERE ver.video_id = v.id
        ORDER BY
          (ver.status = 'READY' OR ver.status IS NULL) DESC,
          ver.is_default DESC,
          ver.sort_order ASC,
          ver.id ASC
        LIMIT 1
      ) vv ON TRUE
      WHERE v.id = ${numericId} AND (v.status = 'READY' OR v.status IS NULL)
      LIMIT 1;
    `;

    const queryLegacy = () => sql`
      SELECT
        v.id,
        v.onedrive_folder_id,
        v.onedrive_item_id,
        v.master_playlist_path,
        v.source_type,
        v.category,
        v.content_rating,
        v.visibility,
        v.user_id,
        v.duration,
        v.m3u8_cache_br,
        CASE WHEN COALESCE(v.source_cache_expires_at, 0) > ${minExpiry}
          THEN v.source_cache_br ELSE NULL END AS source_cache_br
      FROM videos v
      WHERE v.id = ${numericId} AND (v.status = 'READY' OR v.status IS NULL)
      LIMIT 1;
    `;

    const [userId, videoRows] = await Promise.all([
      getSessionUserId(sql),
      queryWithVersions().catch((err) => {
        if (err?.code === '42P01') return queryLegacy();
        throw err;
      }),
    ]);

    const video = videoRows?.[0];
    if (!video) {
      return Response.json(
        { error: 'Video not found' },
        { status: 404, headers: makeHeaders(t0, 'not-found') }
      );
    }

    if (!canViewVideo(video, userId, userId != null && isAdmin(userId))) {
      return Response.json(
        { error: 'Forbidden' },
        { status: 403, headers: makeHeaders(t0, 'forbidden') }
      );
    }

    const mature = isMatureVideo(video);
    if (mature) {
      if (userId == null) {
        return Response.json(
          { error: 'Authentication required' },
          { status: 403, headers: makeHeaders(t0, 'auth-required') }
        );
      }
      const verifiedPref = await resolveServerMaturePreference(request.cookies, userId, sql);
      const allowedByMode =
        verifiedPref.showPosters || (unmaskedCard && verifiedPref.showInFeed && verifiedPref.ageVerified);
      if (!allowedByMode) {
        return Response.json(
          { error: 'Mature preview locked' },
          { status: 403, headers: makeHeaders(t0, 'mature-locked') }
        );
      }
    }

    const duration = Number(video.vv_duration || video.duration || 0);
    const cacheKey = `stream_vid_${video.id}/preview_payload`;

    if (!forceFresh) {
      // Tier 1: Server RAM preview cache (< 2ms)
      const cached = assetCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (cached.payload?.available) {
          if (!cached.sampleRawUrl || isTempauthValid(cached.sampleRawUrl)) {
            return respondPreview(cached.payload, { asJson, headers: makeHeaders(t0, 'ram-hit') });
          }
          assetCache.delete(cacheKey);
        } else {
          return respondPreview({ available: false }, { asJson, headers: makeHeaders(t0, 'ram-neg') });
        }
      }

      // Tier 2: In-memory video sourceCache (`${id}:v:default`) (< 3ms)
      const memSource = sourceCache.get(`${video.id}:v:default`) || sourceCache.get(String(video.id));
      if (memSource && memSource.expiresAt > Date.now() && memSource.data) {
        const built = buildPreviewFromSourceData(memSource.data, duration);
        if (built) {
          assetCache.set(cacheKey, {
            videoId: video.id,
            payload: built.payload,
            sampleRawUrl: built.sampleRawUrl,
            isMature: mature,
            expiresAt: Date.now() + POSITIVE_TTL_MS,
          });
          return respondPreview(built.payload, { asJson, headers: makeHeaders(t0, 'mem-source') });
        }
      }
    }

    // In-flight deduplication across concurrent requests for the same video
    let inflight = !forceFresh ? previewInFlight.get(cacheKey) : null;
    if (!inflight) {
      inflight = resolvePreviewPayloadUncached(video, duration).finally(() => {
        if (previewInFlight.get(cacheKey) === inflight) {
          previewInFlight.delete(cacheKey);
        }
      });
      previewInFlight.set(cacheKey, inflight);
    }

    const resolved = await inflight;
    if (resolved?.payload?.available) {
      assetCache.set(cacheKey, {
        videoId: video.id,
        payload: resolved.payload,
        sampleRawUrl: resolved.sampleRawUrl,
        isMature: mature,
        expiresAt: Date.now() + POSITIVE_TTL_MS,
      });
      return respondPreview(resolved.payload, {
        asJson,
        headers: makeHeaders(t0, resolved.path || 'resolved'),
      });
    }

    assetCache.set(cacheKey, {
      videoId: video.id,
      payload: { available: false },
      sampleRawUrl: null,
      isMature: mature,
      expiresAt: Date.now() + NEGATIVE_TTL_MS,
    });
    return respondPreview(
      { available: false },
      { asJson, headers: makeHeaders(t0, resolved?.path || 'missing') }
    );
  } catch (error) {
    console.error('[Video preview GET]', error?.message);
    return respondPreview({ available: false }, { asJson, headers: makeHeaders(t0, 'error') });
  }
}
