import { NextResponse } from 'next/server';
import { getSessionUserId, accessError } from '@/lib/access';
import { apiError } from '@/lib/apiError';
import { getDb } from '@/lib/db';
import { getAccountQuotaSummary } from '@/lib/uploadLimits';

export const dynamic = 'force-dynamic';

/**
 * GET /api/upload/quota
 * Returns the signed-in user's per-account storage quota and per-file upload limit.
 */
export async function GET() {
  try {
    const sql = getDb();
    const userId = await getSessionUserId(sql);
    if (userId == null) return accessError(401);

    const quota = await getAccountQuotaSummary(sql, userId, { includeLiveDrive: true });

    return NextResponse.json(
      { success: true, quota },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return apiError(err, { context: 'GET /api/upload/quota' });
  }
}
