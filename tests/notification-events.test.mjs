import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
before(async () => {
  for (const file of ['fixtures/notification-base.sql', '../migrations/008_notifications.sql', '../migrations/009_notification_events.sql']) {
    await db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
  }
});
after(() => db.close());
beforeEach(() => db.exec(`
  TRUNCATE users CASCADE;
  INSERT INTO users (id) VALUES (1), (2), (3);
  INSERT INTO videos (id, user_id) VALUES (10, 1);
`));

async function inbox(id) {
  return (await db.query(`
    SELECT kind, actor_id, video_id, message, read_at IS NOT NULL AS seen
    FROM notifications WHERE recipient_id = $1 ORDER BY id
  `, [id])).rows;
}

test('follow + like are atomic, ignore self and other playlists, and remain read on repeat', async () => {
  await db.exec(`
    BEGIN;
    INSERT INTO subscriptions (subscriber_id, channel_id) VALUES (3, 1);
    ROLLBACK;
    INSERT INTO subscriptions (subscriber_id, channel_id) VALUES (2, 1), (1, 1);
    INSERT INTO playlists (id, user_id, kind, title)
    VALUES (1, 1, 'liked', 'Likes'), (2, 2, 'liked', 'Likes'), (3, 3, 'normal', 'Music'), (4, 3, 'watch_later', 'Watch later');
    INSERT INTO playlist_items (playlist_id, video_id) VALUES (1, 10), (2, 10), (3, 10), (4, 10);
    UPDATE notifications SET read_at = NOW();
    DELETE FROM subscriptions WHERE subscriber_id = 2;
    INSERT INTO subscriptions (subscriber_id, channel_id) VALUES (2, 1);
    DELETE FROM playlist_items WHERE playlist_id = 2;
    INSERT INTO playlist_items (playlist_id, video_id) VALUES (2, 10);
  `);
  assert.deepEqual(await inbox(1), [
    { kind: 'new_follower', actor_id: 2, video_id: null, message: null, seen: true },
    { kind: 'like', actor_id: 2, video_id: 10, message: null, seen: true },
  ]);
  await db.exec('DELETE FROM users WHERE id = 2');
  assert.deepEqual(await inbox(1), []);
});

test('only public playable clips reach enabled followers, once per video', async () => {
  await db.exec(`
    INSERT INTO subscriptions (subscriber_id, channel_id, notifications_enabled) VALUES (2, 1, TRUE), (3, 1, FALSE);
    UPDATE videos SET status = 'TRANSCODING';
    UPDATE videos SET status = 'READY', visibility = 'private', transcode_progress = 30;
    UPDATE videos SET visibility = 'unlisted';
  `);
  assert.deepEqual(await inbox(2), []);
  await db.exec(`
    UPDATE videos SET visibility = 'public';
    UPDATE subscriptions SET notifications_enabled = TRUE WHERE subscriber_id = 3;
    UPDATE videos SET status = 'READY', transcode_progress = 95;
    UPDATE videos SET title = 'New title', visibility = 'public';
  `);
  assert.deepEqual(await inbox(2), [{ kind: 'new_video', actor_id: 1, video_id: 10, message: null, seen: false }]);
  assert.deepEqual(await inbox(3), []);
  await db.exec(`
    UPDATE videos SET visibility = 'private';
    UPDATE videos SET visibility = 'public';
    INSERT INTO videos (id, user_id, status) VALUES (11, 1, 'READY');
  `);
  assert.deepEqual((await inbox(2)).map(n => n.video_id), [10, 11]);
  await db.exec('DELETE FROM videos WHERE id = 10');
  assert.deepEqual((await inbox(2)).map(n => n.video_id), [11]);
});

test('HLS notifies the owner on finalize, including partial results and successful repairs', async () => {
  await db.exec(`
    UPDATE videos SET status = 'READY', lane_progress = '{"run_id":"a"}', transcode_progress = 25;
    UPDATE videos SET transcode_progress = 95;
  `);
  assert.deepEqual(await inbox(1), []);
  await db.exec(`
    UPDATE videos SET transcode_progress = 100, lane_progress = '{"run_id":"a","failed_jobs":["hd"]}';
    UPDATE videos SET status = 'READY', transcode_progress = 100;
    UPDATE videos SET lane_progress = '{"run_id":"b"}', transcode_progress = 42;
    UPDATE videos SET transcode_progress = 100, lane_progress = '{"run_id":"b","failed_jobs":[]}';
    UPDATE videos SET status = 'FAILED', lane_progress = '{"run_id":"c"}', error_message = 'private error';
    UPDATE videos SET status = 'FAILED', error_message = 'different error';
    INSERT INTO video_versions (id, video_id, lane_progress) VALUES (10, 10, '{"run_id":"b"}');
    UPDATE video_versions SET status = 'READY', transcode_progress = 100;
    UPDATE video_versions SET lane_progress = '{"run_id":"d"}', transcode_progress = 75;
    UPDATE video_versions SET transcode_progress = 100, error_message = 'private warning';
    INSERT INTO video_versions (id, video_id, lane_progress) VALUES (11, 10, '{"run_id":"d"}');
    UPDATE video_versions SET status = 'FAILED' WHERE id = 11;
    UPDATE videos SET status = 'TRANSCODING', lane_progress = '{"run_id":"e"}', transcode_progress = 50;
    UPDATE videos SET status = 'READY', transcode_progress = 100, error_message = '';
  `);
  assert.deepEqual((await inbox(1)).map(n => [n.kind, n.video_id, n.message]), [
    ['transcode_failed', 10, 'พร้อมรับชมบางความละเอียด'],
    ['transcode_ready', 10, null],
    ['transcode_failed', 10, null],
    ['transcode_ready', 10, null],
    ['transcode_failed', 10, 'พร้อมรับชมบางความละเอียด'],
    ['transcode_failed', 10, null],
    ['transcode_ready', 10, null],
  ]);
});

test('only subtitle worker outcomes notify, with one result per job and no raw errors', async () => {
  await db.exec(`
    UPDATE videos SET subtitle_status = 'ready';
    UPDATE videos SET subtitle_status = 'extracting', subtitle_job_id = '1';
    UPDATE videos SET subtitle_status = 'cancelled';
    UPDATE videos SET subtitle_status = 'extracting', subtitle_job_id = '2';
    UPDATE videos SET subtitle_status = 'failed';
    UPDATE videos SET subtitle_status = 'extracting';
    UPDATE videos SET subtitle_status = 'failed';
    UPDATE videos SET subtitle_status = 'processing', subtitle_job_id = '3';
    UPDATE videos SET subtitle_status = 'paused_quota';
    UPDATE videos SET subtitle_status = 'processing', subtitle_job_id = '4';
    UPDATE videos SET subtitle_status = 'ready';
    UPDATE videos SET title = 'Edit', subtitle_status = 'ready';
  `);
  assert.deepEqual((await inbox(1)).map(n => [n.kind, n.message]), [
    ['subtitle_failed', null],
    ['subtitle_failed', 'พักการสร้างซับชั่วคราวเนื่องจากโควตาเต็ม'],
    ['subtitle_ready', null],
  ]);
});
