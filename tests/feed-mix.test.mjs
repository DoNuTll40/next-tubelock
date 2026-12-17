import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUserTasteProfile, rankHomeFeedVideos } from '../src/lib/recommendationEngine.js';
import { validCursor, subscriptionFeed } from '../src/lib/channelVideos.js';

const nowMs = Date.parse('2026-12-17T12:00:00Z');
function video(id, hours, user_id = id) {
  return { id, user_id, title: String(id), created_at: new Date(nowMs - hours * 3600000).toISOString() };
}

test('Home mixes unseen uploads with older favorites, filtering hidden and unavailable videos', () => {
  const favorites = Array.from({ length: 20 }, (_, i) => ({
    ...video(i + 50, 240, 12), views_count: 100000, category: 'sports',
  }));
  const profile = buildUserTasteProfile(favorites, { subscribedChannelIds: [12], notInterestedIds: [6] });
  const rows = [...favorites, video(1, 1), video(2, 2), video(3, 3), video(6, 0),
    { ...video(7, 0), visibility: 'private' }, { ...video(8, 0), status: 'TRANSCODING' }];
  const ranked = rankHomeFeedVideos(rows, profile, { seed: 3, nowMs });
  assert.ok(ranked.slice(0, 2).some(v => v.id === 1));
  assert.ok([1, 2, 3].every(id => ranked.slice(0, 12).some(v => v.id === id)));
  assert.equal(ranked.length, 23);
  assert.ok(!ranked.some(v => [6, 7, 8].includes(v.id)));
});

test('Home rotates on a new seed without repeats or dropping a single-channel backlog', () => {
  const rows = Array.from({ length: 40 }, (_, i) => video(i + 100, 48, 77));
  const ids = seed => rankHomeFeedVideos(rows, null, { nowMs, seed }).map(v => v.id);
  assert.deepEqual(ids(1), ids(1));
  assert.notDeepEqual(ids(1).slice(0, 15), ids(2).slice(0, 15));
  assert.equal(new Set(ids(1)).size, 40);
});

test('Feed cursor retains per-channel boundaries and skips the lookahead even in the middle', async () => {
  const stamp = '2026-12-17T12:00:00.012345Z';
  const cursor = { until: stamp, after: { 3: [stamp, 42] } };
  const rows = Array.from({ length: 16 }, (_, i) => ({
    ...video(20 - i, 0, i < 4 ? 1 : 2), stamp, until_at: stamp, extra: i === 3,
  }));
  const page = await subscriptionFeed({ query: async () => rows }, 1, {}, cursor);
  assert.equal(page.videos.length, 15);
  assert.deepEqual(page.cursor.after, { 1: [stamp, 18], 2: [stamp, 5], 3: [stamp, 42] });
  assert.ok(validCursor(page.cursor));
  assert.ok(!validCursor({ ...cursor, after: { 1: [stamp, -1] } }));
  assert.ok(!validCursor({ ...cursor, after: { 1: ['bad', 5] } }));
  assert.equal((await subscriptionFeed({ query: async () => [] }, 1, {}, cursor)).cursor, null);
});
