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

const pageSize = 36;

export async function subscriptionFeed(sql, viewerId, preference, page) {
  // Muting a channel only suppresses new alerts. Keep its videos in the feed.
  const [channels, rows] = await sql.transaction([
    sql.query(`
      SELECT u.id, u.name, u.handle, u.picture,
             COALESCE((to_jsonb(s)->>'notifications_enabled')::boolean, TRUE) AS notifications_enabled
      FROM subscriptions s JOIN users u ON u.id = s.channel_id
      WHERE s.subscriber_id = $1 ORDER BY s.created_at DESC, u.id
    `, [viewerId]),
    sql.query(`
      SELECT v.id, v.title, v.duration, v.file_size_bytes, v.resolution, v.fps, v.codec,
             v.thumbnail_url, v.tags, v.category, v.content_rating, v.views_count, v.created_at,
             v.status, v.source_type, v.user_id, COALESCE(v.visibility, 'public') AS visibility,
             h.last_position_seconds, (h.id IS NOT NULL) AS has_watched,
             u.name AS author_name, u.picture AS author_picture, u.handle AS author_handle
      FROM subscriptions s
      JOIN users u ON u.id = s.channel_id
      JOIN videos v ON v.user_id = s.channel_id
      LEFT JOIN watch_history h ON h.video_id = v.id AND h.user_id = s.subscriber_id
      WHERE s.subscriber_id = $1 AND (v.status = 'READY' OR v.status IS NULL)
        AND COALESCE(v.visibility, 'public') = 'public'
        AND ($2::boolean IS NULL OR (${matureVideoPredicate}) = $2)
      ORDER BY v.created_at DESC, v.id DESC LIMIT $3 OFFSET $4
    `, [viewerId, matureFilterValue(preference), pageSize + 1, (page - 1) * pageSize]),
  ], { readOnly: true });
  return { channels, videos: rows.slice(0, pageSize).map(channelVideoCard), hasNext: rows.length > pageSize };
}
