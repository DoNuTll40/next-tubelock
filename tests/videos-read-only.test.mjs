import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { compileFunction } from 'node:vm';
import test from 'node:test';

const [routeSource, feedSource] = await Promise.all([
  fs.readFile(new URL('../src/app/api/videos/route.js', import.meta.url), 'utf8'),
  fs.readFile(new URL('../src/lib/homeFeed.js', import.meta.url), 'utf8'),
]);

// Run the actual handler and feed loader with their external dependencies replaced.
function loadHandler({
  userId = null,
  queryError = null,
  rows = [],
  playlists = [],
  maturePref = { mode: 'hidden', showInFeed: false, onlyMature: false, showPosters: false, duration: null, expiresAt: null, ageVerified: false },
} = {}) {
  const queries = [];
  let connections = 0;
  const sql = async (strings) => {
    const query = strings.join('?').trim();
    queries.push(query);
    assert.match(query, /^SELECT\b/, 'GET must only issue read queries');
    if (queryError) throw queryError;
    if (/FROM videos v\b/.test(query)) return rows;
    return [];
  };
  const dependencies = {
    apiError: () => Response.json({ success: false, data: [] }, { status: 500 }),
    isMatureVideo: (v) => String(v?.content_rating || '').toLowerCase() === 'mature',
    protectVideoPoster: value => value,
    NextResponse: { json: (body, options) => Response.json(body, options) },
    cookies: async () => ({ get: () => undefined }),
    getDb: () => { connections++; return sql; },
    isAdmin: () => userId === 1,
    accessError: status => Response.json({ success: false }, { status }),
    getServerSessionByToken: async () => userId == null ? null : { user: { id: userId } },
    isMusicVideo: () => false,
    buildUserTasteProfile: () => ({}),
    rankHomeFeedVideos: rows => rows,
    resolveServerMaturePreference: async () => maturePref,
    listPublicFeedPlaylists: async (_sql, pref) =>
      playlists.filter((pl) =>
        pref?.onlyMature ? pl.has_mature : pref?.showInFeed ? true : !pl.has_mature
      ),
  };
  const body = `${feedSource}\n${routeSource}`.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const GET = compileFunction(`${body}\nreturn GET;`, Object.keys(dependencies))(...Object.values(dependencies));
  return { GET, queries, connections: () => connections };
}

test('retired schema initialization rejects anonymous and admin requests before opening a database', async () => {
  for (const userId of [null, 1]) {
    const fixture = loadHandler({ userId });
    const response = await fixture.GET(new Request('https://fixture.invalid/api/videos?init=1'));
    assert.equal(response.status, 410);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(fixture.connections(), 0);
    assert.deepEqual(fixture.queries, []);
  }
});

test('public feed and owner/admin library remain read-only', async () => {
  for (const [userId, suffix] of [[null, ''], [2, ''], [2, '?mine=1'], [1, '?mine=1']]) {
    const fixture = loadHandler({ userId });
    const response = await fixture.GET(new Request(`https://fixture.invalid/api/videos${suffix}`));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, data: [] });
    assert.ok(fixture.queries.length > 0);
  }
});

test('schema errors return failure without attempting automatic repair or retry', async () => {
  const fixture = loadHandler({ queryError: new Error('relation videos does not exist') });
  const response = await fixture.GET(new Request('https://fixture.invalid/api/videos'));
  assert.equal(response.status, 500);
  assert.equal(fixture.queries.length, 1);
});

test('anonymous library requests still require authentication', async () => {
  const fixture = loadHandler();
  const response = await fixture.GET(new Request('https://fixture.invalid/api/videos?mine=1'));
  assert.equal(response.status, 401);
  assert.deepEqual(fixture.queries, []);
});

test('public feed hides mature videos by default while Studio (?mine=1) and unlocked feed keep them', async () => {
  const sampleRows = [
    { id: 1, title: 'Normal Clip', content_rating: 'all', status: 'READY', visibility: 'public' },
    { id: 2, title: 'Mature Clip', content_rating: 'mature', status: 'READY', visibility: 'public' },
  ];

  // Default hidden mode excludes mature video from public feed
  const hiddenFeed = loadHandler({ userId: 2, rows: sampleRows });
  const hiddenRes = await hiddenFeed.GET(new Request('https://fixture.invalid/api/videos'));
  assert.equal(hiddenRes.status, 200);
  const hiddenJson = await hiddenRes.json();
  assert.deepEqual(hiddenJson.data.map((v) => v.id), [1]);

  // Unlocked feed (masked or visible) includes mature video
  const unlockedFeed = loadHandler({
    userId: 2,
    rows: sampleRows,
    maturePref: { mode: 'masked', showInFeed: true, onlyMature: false, showPosters: false, duration: 'session', expiresAt: null, ageVerified: true },
  });
  const unlockedRes = await unlockedFeed.GET(new Request('https://fixture.invalid/api/videos'));
  assert.equal(unlockedRes.status, 200);
  const unlockedJson = await unlockedRes.json();
  assert.deepEqual(unlockedJson.data.map((v) => v.id), [1, 2]);

  // Mature-only feed includes ONLY mature videos
  const onlyMatureFeed = loadHandler({
    userId: 2,
    rows: sampleRows,
    maturePref: { mode: 'only', showInFeed: true, onlyMature: true, showPosters: true, duration: 'session', expiresAt: null, ageVerified: true },
  });
  const onlyMatureRes = await onlyMatureFeed.GET(new Request('https://fixture.invalid/api/videos'));
  assert.equal(onlyMatureRes.status, 200);
  const onlyMatureJson = await onlyMatureRes.json();
  assert.deepEqual(onlyMatureJson.data.map((v) => v.id), [2]);

  // Owner Studio (?mine=1) always includes owner's mature videos even when feed mode is hidden
  const studioFeed = loadHandler({ userId: 2, rows: sampleRows });
  const studioRes = await studioFeed.GET(new Request('https://fixture.invalid/api/videos?mine=1'));
  assert.equal(studioRes.status, 200);
  const studioJson = await studioRes.json();
  assert.deepEqual(studioJson.data.map((v) => v.id), [1, 2]);
});

test('home feed ?includePlaylists=1 includes public playlists filtered by mature preference', async () => {
  const sampleRows = [
    { id: 1, title: 'Normal Clip', content_rating: 'all', status: 'READY', visibility: 'public' },
  ];
  const samplePlaylists = [
    { id: 10, title: 'Chill Music', visibility: 'public', kind: 'normal', item_count: 3, has_mature: false },
    { id: 11, title: 'myfans.jp', visibility: 'public', kind: 'normal', item_count: 2, has_mature: true },
  ];

  // Hidden mode excludes playlists containing 18+ videos
  const hiddenFeed = loadHandler({ userId: 2, rows: sampleRows, playlists: samplePlaylists });
  const hiddenRes = await hiddenFeed.GET(new Request('https://fixture.invalid/api/videos?includePlaylists=1'));
  assert.equal(hiddenRes.status, 200);
  const hiddenJson = await hiddenRes.json();
  assert.deepEqual(hiddenJson.playlists.map((p) => p.id), [10]);
  assert.equal(typeof hiddenJson.playlistSeed, 'number');

  // Unlocked mixed mode includes both safe and 18+ public playlists
  const mixedFeed = loadHandler({
    userId: 2,
    rows: sampleRows,
    playlists: samplePlaylists,
    maturePref: { mode: 'visible', showInFeed: true, onlyMature: false, showPosters: true, duration: 'session', expiresAt: null, ageVerified: true },
  });
  const mixedRes = await mixedFeed.GET(new Request('https://fixture.invalid/api/videos?includePlaylists=1'));
  const mixedJson = await mixedRes.json();
  assert.deepEqual(mixedJson.playlists.map((p) => p.id), [10, 11]);

  // Mature-only mode includes ONLY playlists containing 18+ videos
  const onlyFeed = loadHandler({
    userId: 2,
    rows: sampleRows,
    playlists: samplePlaylists,
    maturePref: { mode: 'only', showInFeed: true, onlyMature: true, showPosters: true, duration: 'session', expiresAt: null, ageVerified: true },
  });
  const onlyRes = await onlyFeed.GET(new Request('https://fixture.invalid/api/videos?includePlaylists=1'));
  const onlyJson = await onlyRes.json();
  assert.deepEqual(onlyJson.playlists.map((p) => p.id), [11]);
});
