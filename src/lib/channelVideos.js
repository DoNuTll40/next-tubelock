import { encodeVideoSlug, isMusicVideo, protectVideoPoster } from './videoUtils.js';
import { matureVideoPredicate, matureFilterValue } from './matureVideoSql.js';

export function channelVideoCard(row) {
  const item = protectVideoPoster(row);
  const slug = encodeVideoSlug(item.id, item.category);
  return {
    ...item,
    slug,
    thumbnail_url: item.thumbnail_url?.startsWith('data:') ? `/api/og/${slug}.jpg` : item.thumbnail_url,
    has_watched: Boolean(item.has_watched || item.last_position_seconds != null),
    last_position_seconds: isMusicVideo(item) ? 0 : (Number(item.last_position_seconds) || 0),
    views_count: Number(item.views_count || 0),
    created_at: item.created_at ? new Date(item.created_at).toISOString() : null,
  };
}

const batchSize = 15;
const perChannel = 3;

// Keep PostgreSQL microseconds. Rounding timestamps to JS milliseconds can skip uploads.
export function validCursor(cursor) {
  const timestamp = value => typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value) && Number.isFinite(Date.parse(value));
  return timestamp(cursor?.until) && cursor.after && typeof cursor.after === 'object' &&
    !Array.isArray(cursor.after) && Object.entries(cursor.after).every(([key, pair]) =>
      /^[1-9]\d{0,9}$/.test(key) && Array.isArray(pair) && pair.length === 2 && timestamp(pair[0]) &&
      Number.isInteger(pair[1]) && pair[1] > 0 && pair[1] <= 2147483647);
}

export function subscriptionChannels(sql, viewerId) {
  return sql.query(`
    SELECT u.id, u.name, u.handle, u.picture,
           COALESCE((to_jsonb(s)->>'notifications_enabled')::boolean, TRUE) AS notifications_enabled
    FROM subscriptions s JOIN users u ON u.id = s.channel_id
    WHERE s.subscriber_id = $1 ORDER BY s.created_at DESC, u.id
  `, [viewerId]);
}

export async function subscriptionFeed(sql, viewerId, preference, cursor = null) {
  // Only rank keys. Join poster, history and author details for the final batch.
  // A single global timestamp would skip overflow from a busy channel.
  const rows = await sql.query(`
    WITH bounds AS (
      SELECT COALESCE($3::timestamptz, statement_timestamp()) AS until_at
    ), candidates AS (
      SELECT v.id, v.stamp,
             row_number() OVER (PARTITION BY s.channel_id ORDER BY v.stamp DESC, v.id DESC) AS position
      FROM subscriptions s CROSS JOIN bounds
      CROSS JOIN LATERAL (
        SELECT v.id, COALESCE(v.created_at, 'epoch') AS stamp
        FROM videos v
        WHERE v.user_id = s.channel_id AND (v.status = 'READY' OR v.status IS NULL)
          AND COALESCE(v.visibility, 'public') = 'public'
          AND ($2::boolean IS NULL OR (${matureVideoPredicate}) = $2)
          AND COALESCE(v.created_at, 'epoch') <= bounds.until_at
          AND (COALESCE(v.created_at, 'epoch'), v.id) < (
            COALESCE(($4::jsonb -> s.channel_id::text ->> 0)::timestamptz, 'infinity'),
            COALESCE(($4::jsonb -> s.channel_id::text ->> 1)::int, 0)
          )
        ORDER BY stamp DESC, v.id DESC LIMIT $5
      ) v
      WHERE s.subscriber_id = $1
    ), picked AS (
      SELECT id, stamp, row_number() OVER (ORDER BY (position > $6) ASC, stamp DESC, id DESC) AS slot
      FROM candidates
      ORDER BY slot LIMIT $5
    )
    SELECT v.id, v.title, v.duration, v.file_size_bytes, v.resolution, v.fps, v.codec,
           v.thumbnail_url, v.tags, v.category, v.content_rating, v.views_count, v.created_at,
           v.status, v.source_type, v.user_id, COALESCE(v.visibility, 'public') AS visibility,
           h.last_position_seconds, (h.id IS NOT NULL) AS has_watched,
           u.name AS author_name, u.picture AS author_picture, u.handle AS author_handle,
           to_char(p.stamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp,
           to_char(bounds.until_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS until_at,
           p.slot = $5 AS extra
    FROM picked p JOIN videos v ON v.id = p.id JOIN users u ON u.id = v.user_id
    CROSS JOIN bounds
    LEFT JOIN watch_history h ON h.video_id = v.id AND h.user_id = $1
    ORDER BY p.stamp DESC, v.id DESC
  `, [viewerId, matureFilterValue(preference), cursor?.until ?? null,
    JSON.stringify(cursor?.after ?? {}), batchSize + 1, perChannel]);

  const after = { ...cursor?.after };
  const videos = [];
  for (const { stamp, until_at, extra, ...row } of rows) {
    if (extra) continue;
    after[row.user_id] = [stamp, row.id];
    videos.push(channelVideoCard(row));
  }
  return { videos, cursor: rows.length > batchSize ? { until: rows[0].until_at, after } : null };
}
