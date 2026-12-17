self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

const pushActions = {
  watch: 'รับชม', repair: 'ตรวจสอบและซ่อม', subtitles: 'จัดการคำบรรยาย',
  channel: 'ดูช่อง', inbox: 'เปิดกระดิ่ง',
};

self.addEventListener('push', (event) => {
  let data;
  try { data = event.data?.json(); } catch { /* Fall back to the inbox. */ }
  const id = /^[1-9]\d{0,18}$/.test(data?.id) ? String(data.id) : null;
  const title = typeof data?.title === 'string' && data.title ? data.title : 'TubeLock';
  const options = {
    body: typeof data?.body === 'string' ? data.body : 'มีการแจ้งเตือนใหม่',
    icon: '/images/push-icon.png',
    badge: '/images/push-badge.png',
    lang: 'th',
    tag: id ? 'tubelock-' + id : 'tubelock',
    data: { id },
  };
  if (/^[1-9]\d{0,9}$/.test(data?.posterId)) {
    options.image = '/streams/stream_vid_' + data.posterId + '/poster.jpg';
  }
  if (id && Object.hasOwn(pushActions, data?.action)) {
    options.actions = [{ action: data.action, title: pushActions[data.action] }];
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data?.id;
  let path = /^[1-9]\d{0,18}$/.test(id) ? '/api/notifications/open?id=' + id : '/?inbox=1';
  if (event.action === 'watch') path += '&action=watch';
  event.waitUntil(self.clients.openWindow(new URL(path, self.location.origin).href));
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET') return;

  event.respondWith(fetch(event.request).catch(() => new Response(
    `<!doctype html>
<html lang="th">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>TubeLock — ออฟไลน์</title>
<main style="max-width:32rem;margin:12vh auto;padding:1.25rem;font:1rem system-ui">
  <h1>เปิด TubeLock ไม่ได้</h1>
  <p>ตรวจสอบการเชื่อมต่ออินเทอร์เน็ต แล้วลองอีกครั้ง</p>
  <button type="button" onclick="location.reload()">ลองอีกครั้ง</button>
</main>
</html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )));
});
