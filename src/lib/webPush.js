import { createECDH, ECDH } from 'node:crypto';
import { sendNotification } from 'web-push';
import { pushKinds } from './pushKinds.js';
import { isMatureVideo } from './videoUtils.js';

export function vapidKeys(privateKey = process.env.VAPID_PRIVATE_KEY?.trim()) {
  if (!privateKey) return null;
  const curve = createECDH('prime256v1');
  curve.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  return { privateKey, publicKey: curve.getPublicKey().toString('base64url'), subject: 'https://tubelock.vercel.app' };
}

// Never allow the server to POST to arbitrary client-provided URLs.
export function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || Buffer.byteLength(endpoint) > 2048) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
      url.href === endpoint && url.pathname.length > 1 &&
      /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/.test(url.hostname);
  } catch { return false; }
}

export function validSubscription(sub, kinds) {
  if (!validEndpoint(sub?.endpoint) || !Array.isArray(kinds) || !kinds.length ||
      kinds.length > pushKinds.length || !kinds.every(kind => pushKinds.includes(kind))) return false;
  const { auth, p256dh } = sub.keys || {};
  if (!/^[\w-]{22}$/.test(auth) || !/^[\w-]{87}$/.test(p256dh)) return false;
  try {
    const point = Buffer.from(p256dh, 'base64url');
    return point[0] === 4 && ECDH.convertKey(point, 'prime256v1').equals(point);
  } catch { return false; }
}

const templates = {
  new_video: ['🎬 วิดีโอใหม่จากช่องที่ติดตาม', 'มีคลิปใหม่ให้ดูแล้ว', 'watch'],
  new_follower: ['👋 ผู้ติดตามใหม่', 'มีคนเริ่มติดตามช่องของคุณ', 'channel'],
  like: ['❤️ มีคนชอบวิดีโอของคุณ', 'ดูความเคลื่อนไหวล่าสุดในกระดิ่ง', 'watch'],
  comment: ['💬 ความคิดเห็นใหม่', 'มีคนแสดงความคิดเห็นในวิดีโอของคุณ', 'watch'],
  reply: ['💬 มีคนตอบกลับ', 'เปิดวิดีโอเพื่อดูบทสนทนา', 'watch'],
  transcode_ready: ['✅ แปลงวิดีโอเสร็จแล้ว', 'วิดีโอพร้อมรับชมแล้ว', 'watch'],
  transcode_failed: ['⚠️ การแปลงวิดีโอมีปัญหา', 'ตรวจสอบงานที่ล้มเหลวและเลือกซ่อมได้', 'repair'],
  subtitle_ready: ['✅ คำบรรยายพร้อมแล้ว', 'เปิดเพื่อตรวจทานคำบรรยาย', 'subtitles'],
  subtitle_failed: ['⚠️ สร้างคำบรรยายไม่สำเร็จ', 'ตรวจสอบสาเหตุและลองอีกครั้ง', 'subtitles'],
  announcement: ['🔔 ประกาศจาก TubeLock', 'เปิดกระดิ่งเพื่ออ่านประกาศล่าสุด', 'inbox'],
};

function excerpt(value, limit) {
  const chars = Array.from(String(value ?? '').replace(/[\s\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim());
  return chars.slice(0, limit).join('') + (chars.length > limit ? '…' : '');
}

export function pushPayload(row) {
  if (!row.allowed || !Object.hasOwn(templates, row.kind) || !validEndpoint(row.endpoint)) return null;
  const publicClip = (row.visibility ?? 'public') === 'public' && !isMatureVideo(row);
  const playable = (row.status ?? 'READY') === 'READY';
  if (['new_video', 'reply'].includes(row.kind) && !(publicClip && playable)) return null;
  let [title, body, action] = templates[row.kind];
  if (row.kind === 'new_follower' && !row.actor_handle) action = 'inbox';
  if (row.kind === 'transcode_failed' && row.message) title = '⚠️ พร้อมรับชมบางความละเอียด';
  if (row.kind === 'subtitle_failed' && row.message) title = '⏸️ พักการสร้างคำบรรยาย';
  if (row.show_details) {
    if (row.kind === 'announcement') body = excerpt(row.message, 120) || body;
    if (row.kind === 'new_follower') body = excerpt(row.actor_name, 48) || body;
    if (row.video_id && publicClip) {
      const clip = excerpt(row.video_title, 72) || 'วิดีโอ #' + row.video_id;
      const actor = excerpt(row.actor_name, 32);
      body = actor ? actor + ' · ' + clip : clip;
    }
  }
  if (row.kind === 'announcement' && row.is_test) {
    title = '🔔 ทดสอบการแจ้งเตือน';
    body = 'รับ Push ได้แล้ว แม้ปิดหน้าเว็บอยู่ 🎉';
  }
  const payload = { id: String(row.notification_id), title, body, action };
  if (row.show_details && row.show_poster && publicClip && playable && row.video_id) {
    payload.posterId = row.video_id;
  }
  return payload;
}

async function deliver(sql, row, options, send) {
  const payload = pushPayload(row);
  if (payload) {
    try {
      await send({ endpoint: row.endpoint, keys: { auth: row.auth, p256dh: row.p256dh } },
        JSON.stringify(payload), options);
    } catch (error) {
      const status = error.statusCode;
      if (status === 410 || status === 404) {
        await sql`DELETE FROM push_devices WHERE id = ${row.device_id} AND auth = ${row.auth}`;
      } else if (row.attempts < 5 && (!status || status === 429 || status >= 500 || status === 408)) {
        const retry = Math.max(30 * 2 ** row.attempts, Math.min(86400, Number(error.headers?.['retry-after']) || 0));
        await sql`UPDATE push_queue SET due_at = NOW() + ${retry} * INTERVAL '1 second'
          WHERE device_id = ${row.device_id} AND notification_id = ${row.notification_id}`;
        return;
      } else {
        console.warn('[Web Push] delivery failed', status || 'network');
      }
    }
  }
  await sql`DELETE FROM push_queue WHERE device_id = ${row.device_id} AND notification_id = ${row.notification_id}`;
}

export async function dispatchPush(sql, keys = vapidKeys(), send = sendNotification) {
  if (!keys) return;
  const options = { vapidDetails: keys, TTL: 3600, timeout: 6500 };
  // A lease allows another invocation to recover a batch if the worker exits.
  const until = Date.now() + 23000;
  do {
    const rows = await sql`
      WITH batch AS (
        SELECT device_id, notification_id FROM push_queue
        WHERE due_at <= NOW() ORDER BY due_at, notification_id LIMIT 8 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE push_queue q SET attempts = attempts + 1, due_at = NOW() + INTERVAL '2 minutes'
        FROM batch b WHERE (q.device_id,q.notification_id) = (b.device_id,b.notification_id)
        RETURNING q.*
      )
      SELECT c.*, d.endpoint, d.auth, d.p256dh, n.kind, v.visibility, v.status, v.content_rating, v.category,
        d.show_details, d.show_poster, n.video_id, n.message, v.title AS video_title,
        n.dedupe_key LIKE 'push-test:%' AS is_test,
        actor.handle AS actor_handle, COALESCE(actor.name, actor.handle) AS actor_name,
        (n.read_at IS NULL AND n.recipient_id = d.user_id AND n.kind = ANY(d.kinds)
         AND s.user_id = d.user_id AND s.is_active AND s.expires_at > NOW()
         AND n.created_at > NOW() - INTERVAL '25 hours'
         AND (n.kind <> 'new_video' OR EXISTS (
           SELECT 1 FROM subscriptions WHERE subscriber_id = d.user_id AND channel_id = v.user_id AND notifications_enabled
         ))) AS allowed
      FROM claimed c JOIN push_devices d ON d.id = c.device_id
      JOIN user_sessions s ON s.id = d.session_id JOIN notifications n ON n.id = c.notification_id
      LEFT JOIN videos v ON v.id = n.video_id
      LEFT JOIN users actor ON actor.id = n.actor_id`;
    await Promise.all(rows.map(row => deliver(sql, row, options, send)));
    if (rows.length < 8) break;
  } while (Date.now() < until);
}
