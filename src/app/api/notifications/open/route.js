import { getCachedServerSession } from '@/lib/access';
import { getDb } from '@/lib/db';
import { resolveServerMaturePreference } from '@/lib/matureAccess';
import { openNotification } from '@/lib/notifications';

export async function GET(request) {
  const user = await getCachedServerSession();
  const id = request.nextUrl.searchParams.get('id');
  if (user) {
    const sql = getDb();
    const preference = await resolveServerMaturePreference(request.cookies, user.id, sql);
    const href = await openNotification(sql, user.id, preference, id, request.nextUrl.searchParams.get('action'));
    if (href) return Response.redirect(new URL(href, request.url));
  }
  return Response.redirect(new URL('/?inbox=1', request.url));
}
