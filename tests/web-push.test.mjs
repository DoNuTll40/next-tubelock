import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { validEndpoint, validSubscription, vapidKeys, dispatchPush, pushPayload } from '../src/lib/webPush.js';

const endpoint = 'https://fcm.googleapis.com/fcm/send/example';
const keys = { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') };
const vapid = generateVAPIDKeys();

test('validates destinations and curve keys and signs encrypted VAPID requests', () => {
  for (const bad of ['https://127.0.0.1/test','https://fcm.googleapis.com.evil.com/x','https://user@fcm.googleapis.com/x',
    'http://fcm.googleapis.com/x','https://fcm.googleapis.com:9000/x']) assert.equal(validEndpoint(bad), false);
  assert.ok(validEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.ok(validEndpoint('https://web.push.apple.com/Q'));
  assert.ok(validSubscription({endpoint,keys}, ['like']));
  assert.equal(validSubscription({endpoint,keys}, ['unknown']), false);
  assert.equal(validSubscription({endpoint,keys:{...keys,p256dh:'A'.repeat(87)}}, ['like']), false);
  const vapidDetails = vapidKeys(vapid.privateKey);
  assert.equal(vapidDetails.publicKey, vapid.publicKey);
  const request = generateRequestDetails({endpoint,keys}, 'private message', {vapidDetails});
  assert.ok(!request.body.includes('private message'));
  assert.match(request.headers.Authorization, /^vapid /);
  const row = { allowed:true, endpoint, kind:'new_video', title:'private', notification_id:1 };
  assert.equal(pushPayload({...row, visibility:'private'}), null);
  assert.equal(pushPayload({...row, content_rating:'mature'}), null);
  assert.ok(!JSON.stringify(pushPayload(row)).includes('private'));
});

test('device previews are opt-in and never expose protected clips', () => {
  const row = { endpoint, allowed:true, kind:'transcode_ready', notification_id:9,
    video_id:12, video_title:'Example title', status:'READY', visibility:'public' };
  const preview = { ...row, show_details:true, show_poster:true };
  assert.equal(pushPayload(preview).body, row.video_title);
  assert.equal(pushPayload(preview).posterId, 12);
  assert.equal(pushPayload(preview).action, 'watch');
  assert.equal(pushPayload({...preview,show_poster:false}).posterId, undefined);
  for (const change of [{show_details:false},{visibility:'private'},{visibility:'unlisted'},{content_rating:'mature'},{category:'18+'}]) {
    const payload = pushPayload({...preview,...change});
    assert.equal(payload.posterId, undefined);
    assert.ok(!payload.body.includes(row.video_title));
  }
  assert.equal(pushPayload({...row,kind:'transcode_failed'}).action,'repair');
  const testPush = pushPayload({...row,kind:'announcement',is_test:true});
  assert.match(testPush.title,/ทดสอบ/);
  assert.equal(testPush.action,'inbox');
});

test('queued delivery is per device, leased once, respects reads and revocations and handles 429 and 410', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['fixtures/notification-base.sql','../migrations/008_notifications.sql']) {
    await db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
  }
  await db.exec('CREATE TABLE user_sessions(id INT PRIMARY KEY, user_id INT, is_active BOOLEAN, expires_at TIMESTAMPTZ)');
  await db.exec(await readFile(new URL('../migrations/010_web_push.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/011_push_previews.sql', import.meta.url), 'utf8'));
  const sql = async (parts,...values) => (await db.query(parts.reduce((s,p,i) => s+'$'+i+p),values)).rows;
  await db.exec(`
    INSERT INTO users (id) VALUES (1),(2);
    INSERT INTO user_sessions VALUES (1,1,true,now()+interval '1 day'), (2,2,true,now()+interval '1 day');
    INSERT INTO push_devices (user_id,session_id,endpoint,p256dh,auth,kinds)
      VALUES (1,1,'${endpoint}','p','a','{like}'),(1,1,'${endpoint}2','p','a','{new_video}'),(2,2,'${endpoint}3','p','a','{like}');
    INSERT INTO notifications (recipient_id,kind,dedupe_key) VALUES (1,'like','first'), (1,'like','read'), (2,'like','other');
    UPDATE notifications SET read_at=NOW() WHERE dedupe_key='read';
    UPDATE user_sessions SET is_active=false WHERE id=2;
  `);
  const calls = [];
  const run = (code) => dispatchPush(sql, vapidKeys(vapid.privateKey), async (sub,payload) => {
    calls.push([sub.endpoint,JSON.parse(payload).id]);
    if (code) throw Object.assign(new Error(), { statusCode:code });
  });
  await run(429);
  await run();
  assert.deepEqual(calls, [[endpoint,'1']]);
  await db.exec('UPDATE push_queue SET due_at=now()');
  await Promise.all([run(),run()]);
  assert.equal(calls.length, 2);
  assert.deepEqual(await sql`SELECT * FROM push_queue`, []);
  await db.exec("INSERT INTO notifications (recipient_id,kind,dedupe_key) VALUES (1,'like','gone')");
  await run(410);
  assert.deepEqual(await sql`SELECT endpoint FROM push_devices`, [{ endpoint:endpoint+'2' }]);
});

test('service worker uses the local inbox resolver even for untrusted links', async () => {
  const events = {};
  let displayed, opened;
  const self = { location: {origin:'https://app.example'}, addEventListener: (name, cb) => {events[name]=cb;},
    registration:{showNotification: (_,details) => {displayed=details;}},
    clients:{openWindow: url => {opened=url;}} };
  vm.runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url),'utf8'), {self,URL});
  events.push({data:{json:()=>({id:'91',body:'test',href:'https://outside.example/'})},waitUntil(){}});
  events.notificationclick({notification:{data:displayed.data,close(){}},waitUntil(){}});
  assert.equal(opened,'https://app.example/api/notifications/open?id=91');
  events.push({data:{json:()=>({id:'92',title:'Ready',action:'watch',posterId:42})},waitUntil(){}});
  assert.equal(displayed.actions[0].title,'รับชม');
  assert.equal(displayed.image,'/streams/stream_vid_42/poster.jpg');
  events.notificationclick({notification:{data:displayed.data,close(){}},action:'watch',waitUntil(){}});
  assert.equal(opened,'https://app.example/api/notifications/open?id=92&action=watch');
});
