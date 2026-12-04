import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatMatureUnlockSummary,
  MATURE_FEED_COOKIE,
  MATURE_META_COOKIE,
  MATURE_MODES,
  MATURE_UNLOCK_DURATIONS,
  parseMaturePreferenceFromValues,
  readMaturePreferenceFromCookieString,
  validateAdultBirthDate,
} from '../src/lib/posterPreference.js';
import { resolveServerMaturePreference } from '../src/lib/matureAccess.js';
import { rankHomeFeedVideos, rankRelatedVideos } from '../src/lib/recommendationEngine.js';

test('validateAdultBirthDate enforces exact 18+ birthday and real calendar dates', () => {
  const today = new Date(2026, 11, 4); // 2026-12-04

  assert.equal(validateAdultBirthDate({ year: 2008, month: 12, day: 4 }, today).valid, true);
  assert.equal(validateAdultBirthDate({ year: 2008, month: 12, day: 5 }, today).valid, false);
  assert.equal(validateAdultBirthDate({ year: 2008, month: 12, day: 5 }, today).reason, 'underage');
  assert.equal(validateAdultBirthDate({ year: 2000, month: 2, day: 29 }, today).valid, true);
  assert.equal(validateAdultBirthDate({ year: 2001, month: 2, day: 29 }, today).valid, false);
  assert.equal(validateAdultBirthDate({ year: 2000, month: 2, day: 30 }, today).valid, false);
  assert.equal(validateAdultBirthDate({ year: 2027, month: 1, day: 1 }, today).valid, false);
  assert.equal(validateAdultBirthDate({ year: 0, month: 1, day: 1 }, today).valid, false);
});

test('parseMaturePreferenceFromValues handles hidden, masked, visible, timed 1h, and expired cookies', () => {
  const now = 1_800_000_000_000;

  assert.deepEqual(parseMaturePreferenceFromValues('', '', now), {
    mode: MATURE_MODES.HIDDEN,
    showInFeed: false,
    onlyMature: false,
    showPosters: false,
    duration: null,
    expiresAt: null,
    expired: false,
  });

  const maskedSession = parseMaturePreferenceFromValues('masked', 'session', now);
  assert.equal(maskedSession.mode, MATURE_MODES.MASKED);
  assert.equal(maskedSession.showInFeed, true);
  assert.equal(maskedSession.onlyMature, false);
  assert.equal(maskedSession.showPosters, false);
  assert.equal(maskedSession.duration, MATURE_UNLOCK_DURATIONS.SESSION);

  const visibleDevice = parseMaturePreferenceFromValues('visible', 'device', now);
  assert.equal(visibleDevice.mode, MATURE_MODES.VISIBLE);
  assert.equal(visibleDevice.showInFeed, true);
  assert.equal(visibleDevice.onlyMature, false);
  assert.equal(visibleDevice.showPosters, true);
  assert.equal(visibleDevice.duration, MATURE_UNLOCK_DURATIONS.DEVICE);

  const onlySession = parseMaturePreferenceFromValues('only', 'session', now);
  assert.equal(onlySession.mode, MATURE_MODES.ONLY);
  assert.equal(onlySession.showInFeed, true);
  assert.equal(onlySession.onlyMature, true);
  assert.equal(onlySession.showPosters, true);
  assert.equal(onlySession.duration, MATURE_UNLOCK_DURATIONS.SESSION);

  const activeOneHour = parseMaturePreferenceFromValues('visible', `1h:${now + 1_800_000}`, now);
  assert.equal(activeOneHour.mode, MATURE_MODES.VISIBLE);
  assert.equal(activeOneHour.showInFeed, true);
  assert.equal(activeOneHour.showPosters, true);
  assert.equal(activeOneHour.duration, MATURE_UNLOCK_DURATIONS.ONE_HOUR);
  assert.equal(activeOneHour.expiresAt, now + 1_800_000);
  assert.equal(formatMatureUnlockSummary(activeOneHour, now), 'เหลืออีก 30 นาที');
  assert.equal(
    formatMatureUnlockSummary(
      parseMaturePreferenceFromValues('visible', `1h:${now + 3_620_000}`, now),
      now
    ),
    'เหลืออีก 60 นาที'
  );

  const expiredOneHour = parseMaturePreferenceFromValues('visible', `1h:${now - 1000}`, now);
  assert.equal(expiredOneHour.mode, MATURE_MODES.HIDDEN);
  assert.equal(expiredOneHour.showInFeed, false);
  assert.equal(expiredOneHour.showPosters, false);
  assert.equal(expiredOneHour.expired, true);

  const fromCookie = readMaturePreferenceFromCookieString(
    `foo=bar; ${MATURE_FEED_COOKIE}=masked; ${MATURE_META_COOKIE}=device`,
    now
  );
  assert.equal(fromCookie.mode, MATURE_MODES.MASKED);
  assert.equal(fromCookie.duration, MATURE_UNLOCK_DURATIONS.DEVICE);
});

test('resolveServerMaturePreference enforces login and DB age verification with zero DB overhead when hidden', async () => {
  const makeCookieStore = (map) => ({
    get: (name) => (map[name] ? { value: map[name] } : undefined),
  });

  let dbCalls = 0;
  const makeSql = (verifiedAt) => async () => {
    dbCalls += 1;
    return verifiedAt ? [{ age_verified_at: verifiedAt }] : [];
  };

  // Anonymous viewer is always hidden even if cookies are forged
  const anon = await resolveServerMaturePreference(
    makeCookieStore({ [MATURE_FEED_COOKIE]: 'visible', [MATURE_META_COOKIE]: 'device' }),
    null,
    makeSql('2026-01-01T00:00:00Z')
  );
  assert.equal(anon.mode, MATURE_MODES.HIDDEN);
  assert.equal(dbCalls, 0);

  // Logged-in default hidden issues 0 DB queries
  const defaultHidden = await resolveServerMaturePreference(
    makeCookieStore({}),
    42,
    makeSql('2026-01-01T00:00:00Z')
  );
  assert.equal(defaultHidden.mode, MATURE_MODES.HIDDEN);
  assert.equal(dbCalls, 0);

  // Logged-in WITHOUT age verification cannot unlock via forged cookies
  const unverified = await resolveServerMaturePreference(
    makeCookieStore({ [MATURE_FEED_COOKIE]: 'visible', [MATURE_META_COOKIE]: 'session' }),
    42,
    makeSql(null)
  );
  assert.equal(unverified.mode, MATURE_MODES.HIDDEN);
  assert.equal(unverified.showInFeed, false);
  assert.equal(unverified.showPosters, false);
  assert.equal(dbCalls, 1);

  // Logged-in WITH persisted age verification unlocks cleanly (including mature-only feed)
  const verifiedOnly = await resolveServerMaturePreference(
    makeCookieStore({ [MATURE_FEED_COOKIE]: 'only', [MATURE_META_COOKIE]: 'session' }),
    42,
    makeSql('2026-12-04T02:00:00.000Z')
  );
  assert.equal(verifiedOnly.mode, MATURE_MODES.ONLY);
  assert.equal(verifiedOnly.showInFeed, true);
  assert.equal(verifiedOnly.onlyMature, true);
  assert.equal(verifiedOnly.showPosters, true);
  assert.equal(verifiedOnly.ageVerified, true);
  assert.equal(dbCalls, 2);

  const verified = await resolveServerMaturePreference(
    makeCookieStore({ [MATURE_FEED_COOKIE]: 'masked', [MATURE_META_COOKIE]: 'session' }),
    42,
    makeSql('2026-12-04T02:00:00.000Z')
  );
  assert.equal(verified.mode, MATURE_MODES.MASKED);
  assert.equal(verified.showInFeed, true);
  assert.equal(verified.onlyMature, false);
  assert.equal(verified.showPosters, false);
  assert.equal(verified.ageVerified, true);
  assert.equal(dbCalls, 3);
});

test('rankHomeFeedVideos and rankRelatedVideos respect includeMature / allowMature gates', () => {
  const candidates = [
    { id: 1, title: 'Music Video', category: 'music', content_rating: 'all', status: 'READY', visibility: 'public' },
    { id: 2, title: 'Adult Clip', category: 'general', content_rating: 'mature', status: 'READY', visibility: 'public' },
    { id: 3, title: 'Tech Review', category: 'tech', content_rating: '13+', status: 'READY', visibility: 'public' },
  ];

  const cleanFeed = rankHomeFeedVideos(candidates, null, { includeMature: false, allow18Plus: false });
  assert.deepEqual(cleanFeed.map((v) => v.id).sort(), [1, 3]);

  const mixedFeed = rankHomeFeedVideos(candidates, null, { includeMature: true, allow18Plus: true });
  assert.deepEqual(mixedFeed.map((v) => v.id).sort(), [1, 2, 3]);

  const onlyMatureFeed = rankHomeFeedVideos(candidates, null, { includeMature: true, onlyMature: true, allow18Plus: true });
  assert.deepEqual(onlyMatureFeed.map((v) => v.id), [2]);

  const cleanRelated = rankRelatedVideos(candidates[0], candidates, { allowMature: false });
  assert.deepEqual(cleanRelated.map((v) => v.id), [3]);

  const mixedRelated = rankRelatedVideos(candidates[0], candidates, { allowMature: true });
  assert.deepEqual(mixedRelated.map((v) => v.id).sort(), [2, 3]);

  const onlyMatureRelated = rankRelatedVideos(candidates[0], candidates, { allowMature: true, onlyMature: true });
  assert.deepEqual(onlyMatureRelated.map((v) => v.id), [2]);
});
