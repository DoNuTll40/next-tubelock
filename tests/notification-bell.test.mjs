import assert from 'node:assert/strict';
import test from 'node:test';
import {
  localDestination,
  markNotificationsRead,
  mergeNotifications,
} from '../src/components/navbar/notificationInbox.js';

const page = (ids, nextCursor = null) => ({
  notifications: ids.map((id) => ({ id, readAt: null })),
  nextCursor,
});
const ids = (result) => result.notifications.map((item) => item.id);

test('bell pagination deduplicates rows and preserves the next older cursor during polling', () => {
  const first = page(['8', '7', '6'], '6');
  const older = page(['6', '5', '4'], '4');
  const loaded = mergeNotifications(first, older, true);
  assert.deepEqual(ids(loaded), ['8', '7', '6', '5', '4']);
  assert.equal(loaded.nextCursor, '4');

  // #7 is no longer visible and #8 has been read on another device.
  const fresh = page(['9', '8', '6'], '6');
  fresh.notifications[1].readAt = '2026-12-01T10:00:00Z';
  const result = mergeNotifications(loaded, fresh);
  assert.deepEqual(ids(result), ['9', '8', '6', '5', '4']);
  assert.equal(result.nextCursor, '4');
  assert.equal(result.notifications[1].readAt, '2026-12-01T10:00:00Z');
  const replacement = page(['12', '11', '10'], '10');
  assert.deepEqual(mergeNotifications(result, replacement), replacement);
  assert.deepEqual(mergeNotifications(result, page([])), page([]));
});

test('read receipts target the correct BIGSERIAL row and preserve later arrivals', () => {
  const current = page(['9007199254740993', '9007199254740992', '1']);
  const single = markNotificationsRead(current, { id: '1' }, 'first');
  assert.deepEqual(single.notifications.map((item) => item.readAt), [null, null, 'first']);
  const all = markNotificationsRead(single, { all: true, throughId: '9007199254740992' }, 'second');
  assert.deepEqual(all.notifications.map((item) => item.readAt), [null, 'second', 'first']);
  assert.deepEqual(current.notifications.map((item) => item.readAt), [null, null, null]);
});

test('the bell allows local video, channel and repair links only', () => {
  for (const path of ['/videos/123/edit?tab=tech', '/videos/123/edit?tab=subtitles', '/watch/v_abcdef', '/channel/test']) {
    assert.equal(localDestination(path), path);
  }
  for (const path of [null, undefined, 'javascript:alert(1)', '//example.com', '/\\example.com', '/\t/example.com', 'https://example.com']) {
    assert.equal(localDestination(path), null);
  }
});
