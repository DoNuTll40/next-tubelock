import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  listNotifications, markNotificationsRead, parseInboxQuery, parseReadAction,
} from '../src/lib/notifications.js';
import { encodeVideoSlug, RESTRICTED_POSTER } from '../src/lib/videoUtils.js';

test('notification inputs keep bigint cursors intact and reject ambiguous writes', () => {
  const max = '9223372036854775807';
  const query = value => parseInboxQuery(new URLSearchParams(value));
  assert.deepEqual(query({ cursor: max }), { cursor: max, limit: 20, countOnly: false });
  assert.deepEqual(parseReadAction({ all: true, throughId: max }), { all: true, throughId: max });
  assert.deepEqual(parseReadAction({ id: 7 }), { id: '7' });
  for (const id of ['9223372036854775808', 0, -1, '1.5', '1 OR TRUE', '', null]) {
    assert.equal(query({ cursor: id }), null);
    assert.equal(parseReadAction({ id }), null);
    assert.equal(parseReadAction({ all: true, throughId: id }), null);
  }
  for (const limit of ['0', '51', '2e1']) assert.equal(query({ limit }), null);
  for (const input of [null, {}, { all: 'true' }, { all: true, id: 4 }, { id: Number(max) }]) {
    assert.equal(parseReadAction(input), null);
  }
});

// Emulate Neon's deferred queries while executing the actual SQL in PostgreSQL.
function testSql(db) {
  return {
    query(text, params) {
      const run = async tx => (await tx.query(text, params)).rows;
      return { run, then: (resolve, reject) => run(db).then(resolve, reject) };
    },
    transaction(queries) {
      return db.transaction(async tx => {
        const results = [];
        for (const query of queries) results.push(await query.run(tx));
        return results;
      });
    },
  };
}

test('inbox shares recipient, visibility and maturity rules across lists, badges and reads', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = testSql(db);
  for (const file of ['./fixtures/notification-base.sql', '../migrations/008_notifications.sql']) {
    await db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
  }
  await db.exec(`
    INSERT INTO users (id, name, handle, picture) VALUES
      (1, 'Viewer', 'viewer', NULL), (2, 'Creator', 'creator', 'https://example.org/avatar.jpg');
    INSERT INTO videos (id, user_id, title, status, visibility, content_rating) VALUES
      (11, 2, 'Public', 'READY', 'public', 'all'),
      (12, 2, 'Hidden', 'READY', 'public', E'\\tMature\\n'),
      (13, 2, 'Private', 'READY', 'private', 'all'),
      (14, 1, 'Owner', 'FAILED', 'private', 'mature');
    INSERT INTO notifications (recipient_id, kind, actor_id, video_id, dedupe_key) VALUES
      (1, 'new_follower', 2, NULL, 'follow:2'),
      (1, 'new_video', 2, 11, 'video:11'),
      (1, 'new_video', 2, 12, 'video:12'),
      (1, 'new_video', 2, 13, 'video:13'),
      (1, 'transcode_failed', NULL, 14, 'failed:14'),
      (2, 'new_follower', 1, NULL, 'follow:1');
  `);
  const hidden = { showInFeed: false, showPosters: false };
  const masked = { showInFeed: true, showPosters: false };
  const page = (options = {}, pref = hidden) => listNotifications(sql, 1, pref, {
    limit: 2, cursor: null, ...options,
  });
  const first = await page();
  assert.deepEqual(first.notifications.map(row => row.id), ['5', '2']);
  assert.equal(first.unreadCount, 3);
  assert.equal(first.notifications[0].href, '/videos/14/edit?tab=tech');
  assert.equal(first.notifications[0].videoTitle, null);
  assert.equal(first.notifications[1].href, '/watch/' + encodeVideoSlug(11));
  assert.equal(first.notifications[1].actorName, 'Creator');
  assert.equal(first.nextCursor, '2');
  const last = await page({ cursor: first.nextCursor });
  assert.equal(last.notifications[0].href, '/@creator');
  assert.equal(last.nextCursor, null);
  await db.exec('UPDATE users SET handle = NULL WHERE id = 2');
  assert.equal((await page({ cursor: '2' })).notifications[0].href, null);
  assert.deepEqual(await page({ countOnly: true }), { unreadCount: 3 });
  assert.deepEqual(await page({ countOnly: true }, masked), { unreadCount: 4 });
  assert.equal((await page({}, masked)).notifications[1].thumbnailUrl, RESTRICTED_POSTER);
  const only = await page({}, { ...masked, showPosters: true, onlyMature: true });
  assert.equal(only.notifications[1].thumbnailUrl, '/api/videos/12/poster');
  assert.equal(only.unreadCount, 3);

  const mark = action => markNotificationsRead(sql, 1, hidden, parseReadAction(action));
  assert.deepEqual(await mark({ id: '6' }), { unreadCount: 3 });
  assert.deepEqual(await mark({ id: '2' }), { unreadCount: 2 });
  const readAt = (await page()).notifications[1].readAt;
  assert.ok(readAt);
  await mark({ id: '2' });
  assert.equal((await page()).notifications[1].readAt, readAt);
  await db.exec(`
    INSERT INTO notifications (recipient_id, kind, dedupe_key, message)
    VALUES (1, 'announcement', 'notice', 'Hello'), (1, 'announcement', 'notice', 'Hello')
    ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  `);
  assert.deepEqual(await mark({ all: true, throughId: first.notifications[0].id }), { unreadCount: 1 });
  const notice = (await page()).notifications[0];
  assert.equal(notice.message, 'Hello');
  assert.equal(notice.href, null);
  assert.deepEqual(await mark({ all: true }), { unreadCount: 0 });
  assert.deepEqual((await db.query('SELECT id::int FROM notifications WHERE read_at IS NULL ORDER BY id')).rows,
    [{ id: 3 }, { id: 4 }, { id: 6 }]);
  await db.exec("UPDATE videos SET visibility = 'unlisted' WHERE id = 11");
  assert.deepEqual((await page({ limit: 20 })).notifications.map(row => row.id), ['7', '5', '1']);
  await db.exec('DELETE FROM videos WHERE id = 14');
  assert.deepEqual((await page()).notifications.map(row => row.id), ['7', '1']);
});
