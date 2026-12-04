import {
  HIDDEN_MATURE_STATE,
  readMaturePreferenceFromCookieStore,
} from './posterPreference.js';

/**
 * Server-side resolver for mature (18+) feed visibility & poster reveal.
 * - Anonymous viewers are always locked to 'hidden'.
 * - Default ('hidden') issues 0 extra database queries.
 * - Unlocked states ('masked' | 'visible' | 'only') require a persisted age verification timestamp
 *   in user_settings so manually crafted cookies cannot bypass the 18+ gate.
 */
export async function resolveServerMaturePreference(cookieStore, userId, sql) {
  if (!userId) {
    return { ...HIDDEN_MATURE_STATE, ageVerified: false };
  }

  const parsed = readMaturePreferenceFromCookieStore(cookieStore);
  if (!parsed.showInFeed) {
    return { ...HIDDEN_MATURE_STATE, ageVerified: false };
  }

  if (!sql) {
    return { ...HIDDEN_MATURE_STATE, ageVerified: false };
  }

  try {
    const rows = await sql`
      SELECT preferences->>'mature_age_verified_at' AS age_verified_at
      FROM user_settings
      WHERE user_id = ${userId}
      LIMIT 1;
    `;
    const verifiedAt = rows?.[0]?.age_verified_at;
    if (typeof verifiedAt === 'string' && verifiedAt.trim().length > 0) {
      return { ...parsed, ageVerified: true };
    }
  } catch (err) {
    console.warn('[MATURE_ACCESS_VERIFY_FALLBACK]:', err?.message);
  }

  return { ...HIDDEN_MATURE_STATE, ageVerified: false };
}
