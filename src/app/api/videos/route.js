import { parseHomeIds } from '@/lib/homePagination';
import { apiError } from '@/lib/apiError';
import { protectVideoPoster } from '@/lib/videoUtils';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getDb } from '@/lib/db';
import { isAdmin, accessError, getServerSessionByToken } from '@/lib/access';
import { loadHomeFeed } from '@/lib/homeFeed';

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    // Schema changes belong in migrations, never in a public read endpoint.
    if (searchParams.get('init') === '1') {
      return NextResponse.json(
        { success: false, error: 'Schema initialization is no longer available through this endpoint' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const sql = getDb();

    // Resolve user_id from session cookie
    const cookieStore = await cookies();
    const token = cookieStore.get('tubelock_session')?.value;
    const session = await getServerSessionByToken(token, sql).catch(() => null);
    const userId = session?.user.id ?? null;

    const isMine = searchParams.get('mine') === '1';
    if (isMine && userId == null) {
      return accessError(401);
    }

    const noCacheHeaders = {
      'Cache-Control': 'no-cache, no-store, max-age=0, must-revalidate',
      'CDN-Cache-Control': 'no-cache, no-store',
      'Vercel-CDN-Cache-Control': 'no-cache, no-store',
    };

    if (isMine) {
      const admin = isAdmin(userId);
      const studioRows = await sql`
        SELECT
          v.id, v.title, v.description, v.duration, v.file_size_bytes, v.resolution, v.fps, v.codec,
          v.thumbnail_url, v.tags, v.category, v.content_rating, v.views_count, v.created_at, v.updated_at,
          v.status, v.transcode_progress, v.stage_detail, v.error_message, v.raw_file_name, v.source_type,
          v.user_id, COALESCE(v.visibility, 'public') AS visibility,
          to_jsonb(v)->>'subtitle_status' AS subtitle_status,
          to_jsonb(v)->>'thumbnail_status' AS thumbnail_status,
          to_jsonb(v)->>'user_selected_rating' AS user_selected_rating,
          to_jsonb(v)->>'ai_suggested_rating' AS ai_suggested_rating,
          to_jsonb(v)->>'rating_check_status' AS rating_check_status,
          (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t->>'id', 'label', t->>'label', 'lang', t->>'lang')), '[]'::jsonb)
            FROM jsonb_array_elements(COALESCE(to_jsonb(v)->'subtitle_tracks', '[]'::jsonb)) AS t
          ) AS subtitle_tracks_meta,
          COALESCE(vv_meta.version_count, 0) AS version_count,
          COALESCE(vv_meta.version_badges, '[]'::jsonb) AS version_badges,
          u.name AS author_name,
          u.picture AS author_picture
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
                  'status', vv.status,
                  'transcode_progress', vv.transcode_progress,
                  'is_default', vv.is_default
                ) ORDER BY vv.sort_order ASC, vv.id ASC
              ),
              '[]'::jsonb
            ) AS version_badges
          FROM video_versions vv
          WHERE vv.video_id = v.id
        ) vv_meta ON TRUE
        WHERE (${admin} OR v.user_id = ${userId})
        ORDER BY v.created_at DESC;
      `;

      const studioData = (studioRows || []).map((row) => {
        const tracksMeta = Array.isArray(row.subtitle_tracks_meta) ? row.subtitle_tracks_meta : [];
        const versionBadges = Array.isArray(row.version_badges) ? row.version_badges : [];
        return {
          ...protectVideoPoster(row),
          subtitle_tracks_meta: tracksMeta,
          subtitle_count: tracksMeta.length,
          version_count: Number(row.version_count) || 0,
          version_badges: versionBadges,
        };
      });

      return NextResponse.json({ success: true, data: studioData }, { headers: noCacheHeaders });
    }

    if (searchParams.get('home') === '1') {
      const ids = searchParams.has('ids') ? parseHomeIds(searchParams.get('ids')) : null;
      if (searchParams.has('ids') && !ids) return NextResponse.json({ error: 'Invalid video IDs' }, { status: 400 });
      const feed = await loadHomeFeed(sql, cookieStore, userId, {
        includePlaylists: !ids, homeCategory: searchParams.get('category') || 'all', ids,
      });
      return NextResponse.json({ ...feed, viewerId: userId }, { headers: noCacheHeaders });
    }

    const includePlaylists = searchParams.get('includePlaylists') === '1';
    const feed = await loadHomeFeed(sql, cookieStore, userId, { includePlaylists });
    return NextResponse.json(
      includePlaylists
        ? {
            success: true,
            data: feed.videos,
            playlists: feed.playlists || [],
            playlistSeed: feed.playlistSeed || 1,
          }
        : { success: true, data: feed.videos },
      { headers: noCacheHeaders }
    );
  } catch (err) {
    return apiError(err, { context: 'GET /api/videos', body: { data: [] } });
  }
}
