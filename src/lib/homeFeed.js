import { homePage } from './homePagination';
import { isMatureVideo, isMusicVideo, protectVideoPoster } from './videoUtils';
import { buildUserTasteProfile, rankHomeFeedVideos } from './recommendationEngine';
import { resolveServerMaturePreference } from './matureAccess';
import { listPublicFeedPlaylists } from './playlists';

export async function loadHomeFeed(sql, cookieStore, userId, { includePlaylists = false, homeCategory = null, ids = null } = {}) {
  // ⚡ Ultra-fast Slim Projection with personalized watch_history + slim version badges
  const fetchVideos = async () => {
    if (userId) {
      return sql`
        SELECT
          v.id, v.title, v.duration, v.file_size_bytes, v.resolution, v.fps, v.codec,
          v.thumbnail_url, v.tags, v.category, v.content_rating, v.views_count, v.created_at, v.status, v.source_type,
          v.user_id, COALESCE(v.visibility, 'public') AS visibility,
          h.last_position_seconds,
          h.last_version_id,
          h.updated_at AS last_watched_at,
          (h.id IS NOT NULL) AS has_watched,
          COALESCE(vv_meta.version_count, 0) AS version_count,
          COALESCE(vv_meta.version_badges, '[]'::jsonb) AS version_badges,
          u.name AS author_name,
          u.picture AS author_picture,
          u.handle AS author_handle
        FROM videos v
        LEFT JOIN users u ON v.user_id = u.id
        LEFT JOIN watch_history h ON h.video_id = v.id AND h.user_id = ${userId}
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*)::int AS version_count,
            COALESCE(
              jsonb_agg(
                jsonb_build_object(
                  'id', vv.id,
                  'version_key', vv.version_key,
                  'label', vv.label,
                  'badge', vv.badge,
                  'aspect_label', vv.aspect_label
                ) ORDER BY vv.sort_order ASC, vv.id ASC
              ),
              '[]'::jsonb
            ) AS version_badges
          FROM video_versions vv
          WHERE vv.video_id = v.id AND (vv.status = 'READY' OR vv.status IS NULL)
        ) vv_meta ON TRUE
        WHERE (${ids}::int[] IS NULL OR v.id = ANY(${ids}::int[]))
          AND (v.status = 'READY' OR v.status IS NULL)
          AND COALESCE(v.visibility, 'public') = 'public'
        ORDER BY v.created_at DESC;
      `;
    }
    return sql`
      SELECT
        v.id, v.title, v.duration, v.file_size_bytes, v.resolution, v.fps, v.codec,
        v.thumbnail_url, v.tags, v.category, v.content_rating, v.views_count, v.created_at, v.status, v.source_type,
        v.user_id, COALESCE(v.visibility, 'public') AS visibility,
        NULL AS last_position_seconds,
        NULL AS last_version_id,
        FALSE AS has_watched,
        COALESCE(vv_meta.version_count, 0) AS version_count,
        COALESCE(vv_meta.version_badges, '[]'::jsonb) AS version_badges,
        u.name AS author_name,
        u.picture AS author_picture,
        u.handle AS author_handle
      FROM videos v
      LEFT JOIN users u ON v.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS version_count,
          COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'id', vv.id,
                'version_key', vv.version_key,
                'label', vv.label,
                'badge', vv.badge,
                'aspect_label', vv.aspect_label
              ) ORDER BY vv.sort_order ASC, vv.id ASC
            ),
            '[]'::jsonb
          ) AS version_badges
        FROM video_versions vv
        WHERE vv.video_id = v.id AND (vv.status = 'READY' OR vv.status IS NULL)
      ) vv_meta ON TRUE
      WHERE (${ids}::int[] IS NULL OR v.id = ANY(${ids}::int[]))
          AND (v.status = 'READY' OR v.status IS NULL)
        AND COALESCE(v.visibility, 'public') = 'public'
      ORDER BY v.created_at DESC;
    `;
  };

  const rows = await fetchVideos();


  const sanitizedRows = (rows || []).map((v) => {
    const isMusic = isMusicVideo(v);
    const hasWatched = Boolean(v.has_watched || (v.last_position_seconds !== null && v.last_position_seconds !== undefined));
    return {
      ...protectVideoPoster(v),
      has_watched: hasWatched,
      last_position_seconds: isMusic ? 0 : (Number(v.last_position_seconds) || 0),
      last_watched_at: v.last_watched_at ? new Date(v.last_watched_at).toISOString() : null,
    };
  });

  const maturePref = await resolveServerMaturePreference(cookieStore, userId, sql);
  const visibleRows = maturePref.onlyMature
    ? sanitizedRows.filter((v) => isMatureVideo(v))
    : maturePref.showInFeed
      ? sanitizedRows
      : sanitizedRows.filter((v) => !isMatureVideo(v));

  // A scroll request hydrates only the requested cards, in the original ranking.
  if (ids) {
    const ignored = userId ? await sql`
      SELECT video_id FROM user_video_feedback WHERE user_id = ${userId} AND video_id = ANY(${ids}::int[])
    ` : [];
    const cards = new Map(visibleRows.map(row => [Number(row.id), row]));
    for (const row of ignored) cards.delete(Number(row.video_id));
    return { videos: ids.map(id => cards.get(id)).filter(Boolean), matureMode: maturePref.mode };
  }

  let rankedRows = visibleRows;
  try {
    const allow18Plus = maturePref.showInFeed;
    // One draw per feed request. The Home client retains the order while scrolling.
    const seed = Math.floor(Math.random() * 0x7fffffff);

    if (userId) {
      const [subRows, likedRows, feedbackRows] = await Promise.all([
        sql`SELECT channel_id FROM subscriptions WHERE subscriber_id = ${userId};`.catch(() => []),
        sql`
          SELECT pi.video_id
          FROM playlist_items pi
          JOIN playlists p ON p.id = pi.playlist_id
          WHERE p.user_id = ${userId} AND p.kind = 'liked';
        `.catch(() => []),
        sql`SELECT video_id FROM user_video_feedback WHERE user_id = ${userId};`.catch(() => []),
      ]);

      const userProfile = buildUserTasteProfile(visibleRows, {
        subscribedChannelIds: subRows.map((r) => r.channel_id),
        likedVideoIds: likedRows.map((r) => r.video_id),
        notInterestedIds: feedbackRows.map((r) => r.video_id),
      });

      rankedRows = rankHomeFeedVideos(visibleRows, userProfile, {
        allow18Plus,
        includeMature: maturePref.showInFeed,
        onlyMature: Boolean(maturePref.onlyMature),
        seed,
        limit: homeCategory ? visibleRows.length : 200,
      });
    } else {
      rankedRows = rankHomeFeedVideos(visibleRows, null, {
        allow18Plus: false,
        includeMature: false,
        onlyMature: false,
        seed,
        limit: homeCategory ? visibleRows.length : 200,
      });
    }
  } catch (rankErr) {
    console.warn('[API_VIDEOS_RANK_FALLBACK]:', rankErr?.message);
  }

  if (includePlaylists) {
    const playlists = await listPublicFeedPlaylists(sql, maturePref).catch(() => []);
    const playlistSeed = Math.floor(Math.random() * 0x7fffffff) || 1;
    return {
      ...(homeCategory ? homePage(rankedRows, homeCategory) : { videos: rankedRows }),
      playlists,
      playlistSeed,
      matureMode: maturePref.mode,
    };
  }

  return { videos: rankedRows, matureMode: maturePref.mode };
}
