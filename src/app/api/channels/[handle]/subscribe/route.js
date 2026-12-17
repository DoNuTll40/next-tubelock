import { pushAfter } from '@/lib/pushAfter';
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getCachedServerSession, accessError } from '@/lib/access';
import { apiError } from '@/lib/apiError';
import { normalizeHandleInput } from '@/lib/channelHandle';
import { rateLimitResponse } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request, context) {
  return changeSubscription(request, context, false);
}

export async function PATCH(request, context) {
  return changeSubscription(request, context, true);
}

async function changeSubscription(request, context, preferencesOnly) {
  try {
    const sql = getDb();
    const session = await getCachedServerSession();
    const subscriberId = session?.id ?? null;
    if (subscriberId == null) return accessError(401);
    const limited = await rateLimitResponse(sql, 'channelSubscribe', subscriberId);
    if (limited) return limited;

    const { handle: rawHandle } = await context.params;
    const cleanHandle = normalizeHandleInput(rawHandle);
    if (!cleanHandle) {
      return NextResponse.json({ success: false, error: 'Channel handle is required' }, { status: 400 });
    }

    // An explicit @ identifies a handle even if it consists entirely of digits.
    const isNumeric = !rawHandle.startsWith('@') && /^\d+$/.test(cleanHandle);
    const channelRows = isNumeric
      ? await sql`SELECT id FROM users WHERE id::text = ${cleanHandle} OR handle = ${cleanHandle}
                  ORDER BY (id::text = ${cleanHandle}) DESC LIMIT 1;`
      : await sql`SELECT id, handle FROM users WHERE LOWER(handle) = LOWER(${cleanHandle}) LIMIT 1;`;

    if (!channelRows.length) {
      return NextResponse.json({ success: false, error: 'ไม่พบช่องที่ต้องการติดตาม' }, { status: 404 });
    }

    const channelId = Number(channelRows[0].id);
    if (channelId === Number(subscriberId)) {
      return NextResponse.json({ success: false, error: 'ไม่สามารถติดตามช่องของตัวเองได้' }, { status: 400 });
    }

    const legacyToggle = !preferencesOnly && !request.body;
    const body = legacyToggle ? null : await request.json().catch(() => null);
    if (preferencesOnly) {
      if (typeof body?.notificationsEnabled !== 'boolean') {
        return NextResponse.json({ success: false, error: 'การตั้งค่าไม่ถูกต้อง' }, { status: 400 });
      }
      const rows = await sql`
        UPDATE subscriptions SET notifications_enabled = ${body.notificationsEnabled}
        WHERE subscriber_id = ${subscriberId} AND channel_id = ${channelId}
        RETURNING notifications_enabled;
      `;
      if (!rows.length) {
        return NextResponse.json({ success: false, error: 'คุณยังไม่ได้ติดตามช่องนี้' }, { status: 404 });
      }
      return NextResponse.json({ success: true, subscribed: true, notificationsEnabled: rows[0].notifications_enabled });
    }

    // Older clients send an empty POST. New clients set the desired state so a
    // retry or a stale tab cannot accidentally undo an existing subscription.
    let subscribed = body?.subscribed;
    if (legacyToggle) {
      const existing = await sql`
        SELECT 1 FROM subscriptions WHERE subscriber_id = ${subscriberId} AND channel_id = ${channelId};
      `;
      subscribed = !existing.length;
    }
    if (typeof subscribed !== 'boolean') {
      return NextResponse.json({ success: false, error: 'สถานะการติดตามไม่ถูกต้อง' }, { status: 400 });
    }
    if (!subscribed) {
      await sql`
        DELETE FROM subscriptions
        WHERE subscriber_id = ${subscriberId} AND channel_id = ${channelId};
      `;
    } else {
      await sql`
        INSERT INTO subscriptions (subscriber_id, channel_id)
        VALUES (${subscriberId}, ${channelId})
        ON CONFLICT (subscriber_id, channel_id) DO NOTHING;
      `;
    }

    // Keep channel follows operational even when the app deploys before 008.
    pushAfter(sql);
    const countRows = await sql`
      SELECT COUNT(*)::int AS cnt, bool_or(COALESCE((to_jsonb(s)->>'notifications_enabled')::boolean, TRUE))
        FILTER (WHERE subscriber_id = ${subscriberId}) AS enabled
      FROM subscriptions s WHERE channel_id = ${channelId};
    `;

    return NextResponse.json({
      success: true,
      subscribed: countRows[0].enabled != null,
      notificationsEnabled: countRows[0].enabled ?? true,
      subscriberCount: Number(countRows[0]?.cnt || 0),
    });
  } catch (err) {
    if (preferencesOnly && err.code === '42703') {
      return NextResponse.json({ success: false, error: 'ระบบแจ้งเตือนยังไม่พร้อมใช้งาน' }, { status: 503 });
    }
    return apiError(err, { context: 'POST /api/channels/[handle]/subscribe' });
  }
}
