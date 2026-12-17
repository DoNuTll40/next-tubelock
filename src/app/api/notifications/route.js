import { getCachedServerSession } from '@/lib/access';
import { apiError } from '@/lib/apiError';
import { getDb, retryDbRead } from '@/lib/db';
import { resolveServerMaturePreference } from '@/lib/matureAccess';
import {
  listNotifications,
  markNotificationsRead,
  parseInboxQuery,
  parseReadAction,
} from '@/lib/notifications';

const headers = { 'Cache-Control': 'private, no-store' };

function errorResponse(status, error) {
  return Response.json({ success: false, error }, { status, headers });
}

export async function GET(request) {
  try {
    const user = await getCachedServerSession();
    if (!user) return errorResponse(401, 'Authentication required');
    const query = parseInboxQuery(request.nextUrl.searchParams);
    if (!query) return errorResponse(400, 'Invalid cursor or limit');

    const sql = getDb();
    const preference = await resolveServerMaturePreference(request.cookies, user.id, sql);
    const inbox = await retryDbRead(() => listNotifications(sql, user.id, preference, query));
    return Response.json({ success: true, ...inbox }, { headers });
  } catch (error) {
    if (error.code === '42P01') return errorResponse(503, 'ระบบแจ้งเตือนยังไม่พร้อมใช้งาน');
    return apiError(error, { context: 'GET /api/notifications' });
  }
}

export async function PATCH(request) {
  try {
    const user = await getCachedServerSession();
    if (!user) return errorResponse(401, 'Authentication required');
    const action = parseReadAction(await request.json().catch(() => null));
    if (!action) return errorResponse(400, 'Invalid read action');

    const sql = getDb();
    const preference = await resolveServerMaturePreference(request.cookies, user.id, sql);
    const result = await markNotificationsRead(sql, user.id, preference, action);
    return Response.json({ success: true, ...result }, { headers });
  } catch (error) {
    return apiError(error, { context: 'PATCH /api/notifications' });
  }
}
