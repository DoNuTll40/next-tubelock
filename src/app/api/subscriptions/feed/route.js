import { cookies } from 'next/headers';
import { getCachedServerSession } from '@/lib/access';
import { getDb, retryDbRead } from '@/lib/db';
import { subscriptionFeed, validCursor } from '@/lib/channelVideos';
import { resolveServerMaturePreference } from '@/lib/matureAccess';

// POST keeps the per-channel cursor out of URLs and access logs.
export async function POST(request) {
  const viewer = await getCachedServerSession();
  if (!viewer) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!validCursor(body?.cursor)) return new Response(null, { status: 400 });
  const sql = getDb();
  const preference = await resolveServerMaturePreference(await cookies(), viewer.id, sql);
  if (preference.mode !== body.mode || String(viewer.id) !== String(body.viewerId)) {
    return new Response(null, { status: 409 });
  }
  const page = await retryDbRead(() => subscriptionFeed(sql, viewer.id, preference, body.cursor));
  return Response.json(page, { headers: { 'Cache-Control': 'private, no-store' } });
}
