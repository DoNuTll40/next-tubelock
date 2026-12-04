import { apiError } from '@/lib/apiError';
import { parseDescriptionImages } from '@/lib/descriptionImages.mjs';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getDb } from '@/lib/db';
import { getCachedServerSession } from '@/lib/access';
import { resolveServerMaturePreference } from '@/lib/matureAccess';
import { encodeVideoSlug, isMatureVideo, isMusicVideo, protectVideoPoster } from '@/lib/videoUtils';

export const dynamic = 'force-dynamic';

function extractHashtagTokens(text = '') {
  const matches = parseDescriptionImages(text).text.match(/#([a-zA-Z0-9_\u0E00-\u0E7F]+)/g) || [];
  return matches.map((m) => m.slice(1).toLowerCase());
}

function normalizeTagParam(rawTag) {
  let decoded = String(rawTag || '');
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw
  }
  return decoded.replace(/^#+/, '').trim();
}

export async function GET(request, context) {
  try {
    const { tag: rawTag } = await context.params;
    const cleanTag = normalizeTagParam(rawTag);
    if (!cleanTag) {
      return NextResponse.json({ success: false, error: 'Tag is required' }, { status: 400 });
    }

    const lowerTag = cleanTag.toLowerCase();
    const descPattern = `%#${cleanTag}%`;
    const sql = getDb();
    const [session, cookieStore] = await Promise.all([
      getCachedServerSession(),
      cookies(),
    ]);
    const userId = session?.id ?? null;
    const maturePref = await resolveServerMaturePreference(cookieStore, userId, sql);

    const rows = userId
      ? await sql`
          SELECT
            v.id, v.title, v.description, v.duration, v.file_size_bytes, v.resolution,
            v.fps, v.codec, v.thumbnail_url, v.tags, v.category, v.content_rating,
            v.views_count, v.created_at, v.status, v.source_type, v.user_id,
            COALESCE(v.visibility, 'public') AS visibility,
            h.last_position_seconds,
            (h.id IS NOT NULL) AS has_watched,
            u.name AS author_name, u.picture AS author_picture, u.handle AS author_handle
          FROM videos v
          LEFT JOIN users u ON v.user_id = u.id
          LEFT JOIN watch_history h ON h.video_id = v.id AND h.user_id = ${userId}
          WHERE (v.status = 'READY' OR v.status IS NULL)
            AND COALESCE(v.visibility, 'public') = 'public'
            AND (
              EXISTS (
                SELECT 1
                FROM unnest(COALESCE(v.tags, ARRAY[]::text[])) AS t
                WHERE LOWER(TRIM(LEADING '#' FROM t)) = ${lowerTag}
              )
              OR COALESCE(v.description, '') ILIKE ${descPattern}
            )
          ORDER BY v.views_count DESC NULLS LAST, v.created_at DESC
          LIMIT 120;
        `
      : await sql`
          SELECT
            v.id, v.title, v.description, v.duration, v.file_size_bytes, v.resolution,
            v.fps, v.codec, v.thumbnail_url, v.tags, v.category, v.content_rating,
            v.views_count, v.created_at, v.status, v.source_type, v.user_id,
            COALESCE(v.visibility, 'public') AS visibility,
            u.name AS author_name, u.picture AS author_picture, u.handle AS author_handle
          FROM videos v
          LEFT JOIN users u ON v.user_id = u.id
          WHERE (v.status = 'READY' OR v.status IS NULL)
            AND COALESCE(v.visibility, 'public') = 'public'
            AND (
              EXISTS (
                SELECT 1
                FROM unnest(COALESCE(v.tags, ARRAY[]::text[])) AS t
                WHERE LOWER(TRIM(LEADING '#' FROM t)) = ${lowerTag}
              )
              OR COALESCE(v.description, '') ILIKE ${descPattern}
            )
          ORDER BY v.views_count DESC NULLS LAST, v.created_at DESC
          LIMIT 120;
        `;

    // Verify exact tag match (so #4EVE doesn't accidentally match #4EVEFan from ILIKE)
    const matched = rows.filter((row) => {
      const mature = isMatureVideo(row);
      if (!maturePref.showInFeed && mature) return false;
      if (maturePref.onlyMature && !mature) return false;
      const arrayMatch = Array.isArray(row.tags) && row.tags.some(
        (t) => String(t || '').replace(/^#+/, '').trim().toLowerCase() === lowerTag
      );
      if (arrayMatch) return true;
      const descTags = extractHashtagTokens(row.description);
      return descTags.includes(lowerTag);
    });

    const channelSet = new Set();
    const videos = matched.map((row) => {
      if (row.user_id != null) channelSet.add(String(row.user_id));
      const item = protectVideoPoster(row);
      const isItemMusic = isMusicVideo(item);
      const slug = encodeVideoSlug(item.id, item.category);
      const safeThumb = item.thumbnail_url?.startsWith('data:')
        ? `/api/og/${slug}.jpg`
        : item.thumbnail_url;
      return {
        ...item,
        description: undefined,
        slug,
        thumbnail_url: safeThumb,
        has_watched: Boolean(item.has_watched || (item.last_position_seconds !== null && item.last_position_seconds !== undefined)),
        last_position_seconds: isItemMusic ? 0 : (Number(item.last_position_seconds) || 0),
        views_count: Number(item.views_count || 0),
        created_at: item.created_at ? new Date(item.created_at).toISOString() : null,
      };
    });

    return NextResponse.json({
      success: true,
      tag: cleanTag,
      videoCount: videos.length,
      channelCount: channelSet.size,
      videos,
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return apiError(err, { context: 'GET /api/hashtag/[tag]' });
  }
}
