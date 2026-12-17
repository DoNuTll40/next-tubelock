import { getChannelHref } from './channelHandle.js';
import { matureFilterValue, matureVideoPredicate } from './matureVideoSql.js';
import { encodeVideoSlug, isMatureVideo, RESTRICTED_POSTER } from './videoUtils.js';

// BIGSERIAL cursors stay strings all the way to the browser.
function validId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && BigInt(value) <= 9223372036854775807n;
}

export function parseInboxQuery(params) {
  const cursor = params.get('cursor');
  const limit = params.get('limit') ?? '20';
  if (cursor !== null && !validId(cursor)) return null;
  if (!/^[1-9]\d?$/.test(limit) || Number(limit) > 50) return null;
  return { cursor, limit: Number(limit), countOnly: params.get('count') === '1' };
}

export function parseReadAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (body.all === true && body.id === undefined) {
    if (body.throughId === undefined) return { all: true, throughId: null };
    if (validId(body.throughId)) return { all: true, throughId: String(body.throughId) };
  }
  if (body.all === undefined && body.throughId === undefined && validId(body.id)) {
    return { id: String(body.id) };
  }
  return null;
}

// Share the visibility predicate between pages, badge and read receipts.
// $2 selects mature-only (true), general-only (false) or all (null).
// Owners still need processing alerts when a video isn't public or playable.
const inbox = `
  FROM notifications n
  LEFT JOIN videos v ON v.id = n.video_id`;
const visible = `
  WHERE n.recipient_id = $1 AND (
    n.video_id IS NULL OR v.user_id = $1 OR (
      n.kind IN ('new_video', 'reply')
      AND COALESCE(v.visibility, 'public') = 'public'
      AND (v.status = 'READY' OR v.status IS NULL)
      AND ($2::boolean IS NULL OR ${matureVideoPredicate} = $2)
    )
  )`;

function inboxParams(userId, preference) {
  return [userId, matureFilterValue(preference)];
}

export async function openNotification(sql, userId, preference, id, action) {
  if (!validId(id)) return null;
  const [row] = await sql.query(`
    SELECT n.kind, n.video_id, v.category, actor.handle AS actor_handle
    ${inbox} LEFT JOIN users actor ON actor.id = n.actor_id
    ${visible} AND n.id = $3::bigint
  `, [...inboxParams(userId, preference), id]);
  if (!row) return null;
  const href = action === 'watch' && row.kind === 'transcode_ready' && row.video_id
    ? `/watch/${encodeVideoSlug(row.video_id, row.category)}`
    : notificationHref(row);
  if (href) await markNotificationsRead(sql, userId, preference, { id });
  return href;
}

function countUnread(sql, params) {
  return sql.query(`SELECT COUNT(*)::int AS unread ${inbox} ${visible} AND n.read_at IS NULL`, params);
}

function notificationHref(row) {
  if (row.kind === 'new_follower') return getChannelHref(row.actor_handle);
  if (row.kind === 'announcement' || !row.video_id) return null;
  if (row.kind.startsWith('transcode_')) return `/videos/${row.video_id}/edit?tab=tech`;
  if (row.kind.startsWith('subtitle_')) return `/videos/${row.video_id}/edit?tab=subtitles`;
  return `/watch/${encodeVideoSlug(row.video_id, row.category)}`;
}

// Never embed inline image data or return a remote URL for a protected poster.
function imageUrl(url) {
  return url && /^(?:https:\/\/|\/(?![\/\\]))/i.test(url) ? url : null;
}

export function formatNotification(row, preference) {
  const mature = isMatureVideo(row);
  let thumbnailUrl = null;
  if (row.video_id && (row.status === 'READY' || row.status == null)) {
    if (mature) {
      thumbnailUrl = preference.showPosters ? `/api/videos/${row.video_id}/poster` : RESTRICTED_POSTER;
    } else {
      thumbnailUrl = imageUrl(row.thumbnail_url) || `/streams/stream_vid_${row.video_id}/poster.jpg`;
    }
  }
  return {
    id: String(row.id),
    kind: row.kind,
    actorName: row.actor_name || row.actor_handle || null,
    actorAvatar: imageUrl(row.actor_picture),
    videoTitle: mature && !preference.showInFeed ? null : row.title || null,
    thumbnailUrl,
    message: row.message || null,
    href: notificationHref(row),
    createdAt: new Date(row.created_at).toISOString(),
    readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
  };
}

export async function listNotifications(sql, userId, preference, { cursor, limit, countOnly }) {
  const params = inboxParams(userId, preference);
  if (countOnly) {
    const [count] = await countUnread(sql, params);
    return { unreadCount: count.unread };
  }
  const [rows, [count]] = await sql.transaction([
    sql.query(`
      SELECT n.id::text, n.kind, n.video_id, n.message, n.created_at, n.read_at,
             actor.name AS actor_name, actor.handle AS actor_handle,
             CASE WHEN octet_length(actor.picture) <= 4096 THEN actor.picture END AS actor_picture,
             v.title, v.category, v.content_rating, v.status,
             CASE WHEN octet_length(v.thumbnail_url) <= 4096 THEN v.thumbnail_url END AS thumbnail_url
      ${inbox}
      LEFT JOIN users actor ON actor.id = n.actor_id
      ${visible}
      AND ($3::bigint IS NULL OR n.id < $3)
      ORDER BY n.id DESC LIMIT $4`, [...params, cursor, limit + 1]),
    countUnread(sql, params),
  ], { readOnly: true, isolationLevel: 'RepeatableRead' });
  const notifications = rows.slice(0, limit).map(row => formatNotification(row, preference));
  return {
    notifications,
    unreadCount: count.unread,
    nextCursor: rows.length > limit ? notifications.at(-1).id : null,
  };
}

export async function markNotificationsRead(sql, userId, preference, action) {
  const params = inboxParams(userId, preference);
  // Bound mark-all to the newest item the viewer has seen when supplied.
  const scope = action.all ? '($3::bigint IS NULL OR n.id <= $3)' : 'n.id = $3::bigint';
  const [, [count]] = await sql.transaction([
    sql.query(`
      UPDATE notifications SET read_at = NOW()
      WHERE recipient_id = $1 AND read_at IS NULL AND id IN (
        SELECT n.id ${inbox} ${visible} AND n.read_at IS NULL AND ${scope}
      )`, [...params, action.all ? action.throughId : action.id]),
    countUnread(sql, params),
  ]);
  return { unreadCount: count.unread };
}
