import { getGraphToken, getUserDriveId } from './onedriveServer.js';

export const GIB = 1024 ** 3;

function bytesFromEnv(name, defaultGiB) {
  const configuredGiB = Number(process.env[name]);
  const bytes = Math.floor(configuredGiB * GIB);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : defaultGiB * GIB;
}

function optionalQuotaBytesFromEnv(name) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase();
  if (!raw || raw === '0' || raw === 'unlimited' || raw === 'none' || raw === 'infinity') {
    return null;
  }
  const configuredGiB = Number(raw);
  const bytes = Math.floor(configuredGiB * GIB);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

// Default: up to 64 GiB per video upload, unlimited total storage quota per account (overridable via env)
export const MAX_UPLOAD_BYTES = bytesFromEnv('TUBELOCK_MAX_UPLOAD_GIB', 64);
export const USER_STORAGE_QUOTA_BYTES = optionalQuotaBytesFromEnv('TUBELOCK_USER_STORAGE_GIB');
export const IS_ACCOUNT_QUOTA_UNLIMITED = USER_STORAGE_QUOTA_BYTES == null;

export function formatQuotaGiB(bytes) {
  const gib = Number(bytes || 0) / GIB;
  if (!Number.isFinite(gib) || gib <= 0) return '0';
  return Number.isInteger(gib) ? String(gib) : gib.toFixed(2).replace(/\.?0+$/, '');
}

async function* listDriveItems(token, driveId, folder) {
  const firstPage = `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${folder}:/children?$select=name,size,folder,file`;
  let page = firstPage;
  while (page) {
    if (new URL(page).origin !== 'https://graph.microsoft.com') {
      throw new Error('Unexpected OneDrive storage pagination origin');
    }
    const response = await fetch(page, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (response.status === 404 && page === firstPage) return;
    if (!response.ok) throw new Error(`Unable to read OneDrive storage inventory (${response.status})`);

    const data = await response.json();
    yield* data.value ?? [];
    page = data['@odata.nextLink'];
  }
}

export async function getUserStorageUsage(sql, ownerId) {
  const assets = await sql`
    SELECT id AS video_id, NULL::int AS version_id, raw_file_name, TRUE AS owned_parent
    FROM videos WHERE user_id = ${ownerId}
    UNION ALL
    SELECT v.id AS video_id, vv.id AS version_id, vv.raw_file_name, v.user_id IS NOT NULL AS owned_parent
    FROM video_versions vv JOIN videos v ON v.id = vv.video_id
    WHERE v.user_id = ${ownerId} OR (v.user_id IS NULL AND vv.upload_quota_user_id = ${ownerId});
  `;
  const usage = { videoBytes: {}, rawBytes: Object.create(null) };
  if (assets.length === 0) return usage;

  const ownedVideoIds = new Set();
  const ownedVersionFolders = new Set();
  const rawVideoIds = new Map();
  for (const asset of assets) {
    if (asset.owned_parent) {
      ownedVideoIds.add(Number(asset.video_id));
    } else {
      ownedVersionFolders.add(`stream_vid_${asset.video_id}_v${asset.version_id}`);
    }
    if (asset.raw_file_name) rawVideoIds.set(asset.raw_file_name.toLowerCase(), asset.video_id);
  }

  const token = await getGraphToken();
  const driveId = encodeURIComponent(await getUserDriveId(token));
  const addUsage = (videoId, itemSize) => {
    const size = Number(itemSize);
    if (itemSize == null || !Number.isSafeInteger(size) || size < 0) throw new Error('Invalid OneDrive item size');
    usage.videoBytes[videoId] = (usage.videoBytes[videoId] || 0) + size;
  };
  for await (const item of listDriveItems(token, driveId, 'streams')) {
    if (!item.folder) continue;
    const name = String(item.name || '').toLowerCase();
    const videoId = Number(name.match(/^stream_vid_(\d+)/)?.[1]);
    if (ownedVideoIds.has(videoId) || ownedVersionFolders.has(name)) addUsage(videoId, item.size);
  }
  if (rawVideoIds.size > 0) {
    for await (const item of listDriveItems(token, driveId, 'raw')) {
      if (!item.file && !item.folder) continue;
      const name = String(item.name || '').toLowerCase();
      const videoId = rawVideoIds.get(name);
      if (videoId == null) continue;
      addUsage(videoId, item.size);
      usage.rawBytes[name] = Number(item.size);
    }
  }
  return usage;
}

/**
 * Computes the per-account storage quota breakdown matching reserve_upload_capacity() in Postgres.
 */
export async function getAccountQuotaSummary(
  sql,
  ownerId,
  { includeLiveDrive = false, preloadedStorageUsage = null } = {}
) {
  let storageUsage = preloadedStorageUsage || { videoBytes: {}, rawBytes: {} };

  if (!preloadedStorageUsage && includeLiveDrive) {
    try {
      storageUsage = await getUserStorageUsage(sql, ownerId);
    } catch (err) {
      console.warn('[AccountQuota] Falling back to DB-only usage:', err?.message);
    }
  }

  const storageJson = JSON.stringify({
    videoBytes: storageUsage?.videoBytes || {},
    rawBytes: storageUsage?.rawBytes || {},
  });

  const [allocRows, reserveRows] = await Promise.all([
    sql`
      WITH assets AS (
        SELECT v.id AS video_id, v.status, v.raw_file_name,
          GREATEST(COALESCE(v.upload_reserved_bytes, 0), COALESCE(v.file_size_bytes, 0), 0)::bigint AS bytes
        FROM videos v
        WHERE v.user_id = ${ownerId}
          AND NOT EXISTS (SELECT 1 FROM video_versions vv WHERE vv.video_id = v.id)
        UNION ALL
        SELECT vv.video_id, vv.status, vv.raw_file_name,
          GREATEST(COALESCE(vv.upload_reserved_bytes, 0), COALESCE(vv.file_size_bytes, 0), 0)::bigint AS bytes
        FROM video_versions vv
        JOIN videos v ON v.id = vv.video_id
        WHERE v.user_id = ${ownerId} OR (v.user_id IS NULL AND vv.upload_quota_user_id = ${ownerId})
      ),
      totals AS (
        SELECT video_id,
          SUM(bytes)::bigint AS recorded_bytes,
          SUM(CASE WHEN status = 'UPLOADING' THEN GREATEST(
            bytes - COALESCE((${storageJson}::jsonb -> 'rawBytes' ->> LOWER(raw_file_name))::bigint, 0),
            0
          ) ELSE 0 END)::bigint AS pending_bytes
        FROM assets
        GROUP BY video_id
      )
      SELECT
        COUNT(*)::int AS video_count,
        COALESCE(SUM(GREATEST(
          recorded_bytes,
          pending_bytes + COALESCE((${storageJson}::jsonb -> 'videoBytes' ->> video_id::text)::bigint, 0)
        )), 0)::bigint AS allocated_bytes
      FROM totals;
    `,
    sql`
      SELECT
        COUNT(*)::int AS active_reservations,
        COALESCE(SUM(file_size_bytes), 0)::bigint AS reserved_bytes
      FROM upload_reservations
      WHERE user_id = ${ownerId} AND expires_at > NOW();
    `.catch(() => [{ active_reservations: 0, reserved_bytes: 0 }]),
  ]);

  const allocatedBytes = Math.max(0, Number(allocRows?.[0]?.allocated_bytes || 0));
  const reservedBytes = Math.max(0, Number(reserveRows?.[0]?.reserved_bytes || 0));
  const videoCount = Number(allocRows?.[0]?.video_count || 0);
  const activeReservations = Number(reserveRows?.[0]?.active_reservations || 0);
  const usedBytes = allocatedBytes + reservedBytes;
  const quotaBytes = USER_STORAGE_QUOTA_BYTES;
  const unlimited = quotaBytes == null;
  const remainingBytes = unlimited ? null : Math.max(0, quotaBytes - usedBytes);
  const usedPercentage = unlimited
    ? null
    : quotaBytes > 0
      ? Number(Math.min(100, (usedBytes / quotaBytes) * 100).toFixed(1))
      : 0;

  return {
    unlimited,
    usedBytes,
    allocatedBytes,
    reservedBytes,
    quotaBytes,
    remainingBytes,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    usedGB: Number((usedBytes / GIB).toFixed(2)),
    allocatedGB: Number((allocatedBytes / GIB).toFixed(2)),
    reservedGB: Number((reservedBytes / GIB).toFixed(2)),
    quotaGB: unlimited ? null : Number((quotaBytes / GIB).toFixed(2)),
    remainingGB: unlimited ? null : Number((remainingBytes / GIB).toFixed(2)),
    maxUploadGB: Number((MAX_UPLOAD_BYTES / GIB).toFixed(2)),
    usedPercentage,
    videoCount,
    activeReservations,
  };
}

export async function reserveUploadCapacity(sql, ownerId, rawFileName, fileSize) {
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) return false;
  if (USER_STORAGE_QUOTA_BYTES == null) {
    await sql`
      INSERT INTO upload_reservations (raw_file_name, user_id, file_size_bytes)
      VALUES (${rawFileName}::text, ${ownerId}::int, ${fileSize}::bigint);
    `;
    return true;
  }
  if (fileSize > USER_STORAGE_QUOTA_BYTES) return false;
  const storageUsage = await getUserStorageUsage(sql, ownerId);
  const [result] = await sql`
    SELECT reserve_upload_capacity(
      ${ownerId}::int, ${rawFileName}::text, ${fileSize}::bigint,
      ${USER_STORAGE_QUOTA_BYTES}::bigint, ${JSON.stringify(storageUsage)}::jsonb
    ) AS allowed;
  `;
  return result.allowed;
}

export async function getRawUploadSize(rawFileName) {
  if (typeof rawFileName !== 'string' || !rawFileName || /[\\/]/.test(rawFileName) ||
    rawFileName === '.' || rawFileName === '..') return null;
  const token = await getGraphToken();
  const driveId = encodeURIComponent(await getUserDriveId(token));
  const response = await fetch(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/raw/${encodeURIComponent(rawFileName)}?$select=file,folder,size`,
    { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Unable to verify OneDrive upload (${response.status})`);

  const item = await response.json();

  // Multi-part folder upload: sum exact part_XX.bin file sizes to avoid folder-size eventual consistency lag
  if (item.folder) {
    let totalPartBytes = 0;
    let partCount = 0;
    for await (const child of listDriveItems(token, driveId, `raw/${encodeURIComponent(rawFileName)}`)) {
      if (!child.file || !/^part_\d+\.bin$/i.test(String(child.name || ''))) continue;
      const childSize = Number(child.size);
      if (child.size == null || !Number.isSafeInteger(childSize) || childSize < 0) {
        throw new Error('Invalid OneDrive multi-part metadata');
      }
      totalPartBytes += childSize;
      partCount += 1;
    }
    return partCount > 0 ? totalPartBytes : 0;
  }

  const size = Number(item.size);
  if (!item.file || item.size == null || !Number.isSafeInteger(size) || size < 0) {
    throw new Error('Invalid OneDrive upload metadata');
  }
  return size;
}
