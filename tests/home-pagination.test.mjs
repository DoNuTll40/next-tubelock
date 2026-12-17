import test from 'node:test';
import assert from 'node:assert/strict';
import { homePage, parseHomeIds, NEXT_BATCH } from '../src/lib/homePagination.js';
import { rankHomeFeedVideos } from '../src/lib/recommendationEngine.js';

const videos = Array.from({ length: 247 }, (_, i) => ({
  id: i + 1, title: 'clip ' + i, user_id: i % 8, category: i >= 220 ? 'gaming' : 'general',
}));

test('Home sends 18 cards and preserves ranked order beyond the original 200 card limit', () => {
  const ranked = rankHomeFeedVideos(videos, null, { seed: 7, limit: videos.length });
  const page = homePage(ranked, 'all');
  assert.equal(page.videos.length, 18);
  assert.equal(NEXT_BATCH, 12);
  const ids = [...page.videos.map(v => v.id), ...page.remainingIds];
  assert.deepEqual(ids, ranked.map(v => v.id));
  assert.equal(new Set(ids).size, videos.length);
});

test('category chips apply beyond the visible cards before pagination', () => {
  const page = homePage(videos, 'gaming');
  assert.equal(page.videos[0].id, 221);
  assert.equal(page.remainingIds.length, 9);
  assert.deepEqual(homePage(videos, 'av1'), { videos: [], remainingIds: [] });
});

test('follow-up requests accept at most 12 unique positive PostgreSQL integer IDs', () => {
  assert.deepEqual(parseHomeIds('7,5,7,8'), [7,5,8]);
  for (const value of ['', '-1', '1.5', '1,,3', '0', '2147483648', videos.slice(0,13).map(v => v.id).join(',')]) {
    assert.equal(parseHomeIds(value), null);
  }
});
