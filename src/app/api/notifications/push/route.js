import { getServerSessionByToken } from '@/lib/access';
import { getDb } from '@/lib/db';
import { rateLimitResponse } from '@/lib/rateLimit';
import { validEndpoint, validSubscription, vapidKeys } from '@/lib/webPush';

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request) {
  if (request.headers.get('origin') !== request.nextUrl.origin ||
      !request.headers.get('content-type')?.startsWith('application/json')) return reply({}, 403);
  const sql = getDb();
  const session = await getServerSessionByToken(request.cookies.get('tubelock_session')?.value, sql);
  if (!session) return reply({}, 401);
  const { sessionId, user } = session;
  const { action, subscription, kinds, showDetails = false, showPoster = false } = (await request.json().catch(() => null)) || {};
  const endpoint = subscription?.endpoint;
  if (action === 'status') {
    const keys = vapidKeys();
    if (!keys) return reply({}, 503);
    const [device] = validEndpoint(endpoint) ? await sql`
      SELECT kinds, show_details, show_poster FROM push_devices
      WHERE user_id = ${user.id} AND session_id = ${sessionId} AND endpoint = ${endpoint}
    ` : [];
    return reply({ publicKey: keys.publicKey, kinds: device?.kinds ?? null,
      showDetails: device?.show_details ?? false, showPoster: device?.show_poster ?? false });
  }
  const limited = await rateLimitResponse(sql, 'pushDevice', user.id);
  if (limited) return limited;
  if (!validEndpoint(endpoint)) return reply({}, 400);
  if (action === 'disable') {
    await sql`DELETE FROM push_devices WHERE user_id = ${user.id} AND session_id = ${sessionId} AND endpoint = ${endpoint}`;
    return reply({ success: true });
  }
  if (action !== 'enable' || !validSubscription(subscription, kinds)) return reply({}, 400);
  if (typeof showDetails !== 'boolean' || typeof showPoster !== 'boolean') return reply({}, 400);
  if (!vapidKeys()) return reply({}, 503);
  const { auth, p256dh } = subscription.keys;
  const rows = await sql`
    INSERT INTO push_devices (user_id,session_id,endpoint,auth,p256dh,kinds,show_details,show_poster)
    SELECT user_id,id,${endpoint},${auth},${p256dh},${kinds}::text[],${showDetails},${showDetails && showPoster}
    FROM user_sessions WHERE id = ${sessionId} AND user_id = ${user.id} AND is_active AND expires_at > NOW()
    ON CONFLICT (endpoint) DO UPDATE SET session_id = EXCLUDED.session_id,
      kinds = EXCLUDED.kinds, show_details = EXCLUDED.show_details,
      show_poster = EXCLUDED.show_poster, updated_at = NOW()
    WHERE push_devices.user_id = EXCLUDED.user_id AND push_devices.auth = EXCLUDED.auth
      AND push_devices.p256dh = EXCLUDED.p256dh
    RETURNING id`;
  return reply({ success: rows.length > 0 }, rows.length ? 200 : 409);
}
