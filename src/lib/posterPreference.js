export const POSTER_PREFERENCE = 'tubelock_allow_18plus';
export const MATURE_FEED_COOKIE = 'tubelock_mature_feed';
export const MATURE_META_COOKIE = 'tubelock_mature_meta';
export const MATURE_SYNC_STORAGE_KEY = 'tubelock_mature_sync';
export const MATURE_CHANGE_EVENT = 'tubelock_18plus_changed';
export const FEED_CACHE_KEY = '__TUBELOCK_FEED_CACHE__';

export const MATURE_MODES = Object.freeze({
  HIDDEN: 'hidden',
  MASKED: 'masked',
  VISIBLE: 'visible',
  ONLY: 'only',
});

export const MATURE_UNLOCK_DURATIONS = Object.freeze({
  SESSION: 'session',
  ONE_HOUR: '1h',
  DEVICE: 'device',
});

export const MATURE_ONE_HOUR_SEC = 3600;
export const MATURE_ONE_HOUR_MS = MATURE_ONE_HOUR_SEC * 1000;
export const MATURE_DEVICE_MAX_AGE_SEC = 31536000;

export const HIDDEN_MATURE_STATE = Object.freeze({
  mode: MATURE_MODES.HIDDEN,
  showInFeed: false,
  onlyMature: false,
  showPosters: false,
  duration: null,
  expiresAt: null,
  expired: false,
});

export function normalizeMatureMode(raw) {
  if (raw === MATURE_MODES.ONLY) return MATURE_MODES.ONLY;
  if (raw === MATURE_MODES.VISIBLE) return MATURE_MODES.VISIBLE;
  if (raw === MATURE_MODES.MASKED) return MATURE_MODES.MASKED;
  return MATURE_MODES.HIDDEN;
}

export function shouldRevealMaturePosters(mode) {
  return mode === MATURE_MODES.VISIBLE || mode === MATURE_MODES.ONLY;
}

export function normalizeUnlockDuration(raw) {
  if (raw === MATURE_UNLOCK_DURATIONS.ONE_HOUR) return MATURE_UNLOCK_DURATIONS.ONE_HOUR;
  if (raw === MATURE_UNLOCK_DURATIONS.DEVICE) return MATURE_UNLOCK_DURATIONS.DEVICE;
  return MATURE_UNLOCK_DURATIONS.SESSION;
}

/**
 * Validates that a birth date is a real calendar date and the person is at least 18 years old.
 * Used identically on client and server so age verification cannot be bypassed.
 */
export function validateAdultBirthDate(input, now = new Date()) {
  const year = Number(input?.year);
  const month = Number(input?.month);
  const day = Number(input?.day);
  const currentYear = now.getFullYear();

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > currentYear ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return {
      valid: false,
      reason: 'invalid_date',
      message: 'กรุณาเลือกวัน เดือน และปีเกิดให้ครบถ้วนและถูกต้อง',
    };
  }

  const birthDate = new Date(year, month - 1, day);
  if (
    birthDate.getFullYear() !== year ||
    birthDate.getMonth() !== month - 1 ||
    birthDate.getDate() !== day
  ) {
    return {
      valid: false,
      reason: 'invalid_calendar_date',
      message: 'วันที่ที่เลือกไม่มีอยู่ในปฏิทิน กรุณาตรวจสอบอีกครั้ง',
    };
  }

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (birthDate > todayStart) {
    return {
      valid: false,
      reason: 'future_date',
      message: 'วันเกิดไม่สามารถเป็นวันที่ในอนาคตได้',
    };
  }

  let age = now.getFullYear() - year;
  const monthDiff = (now.getMonth() + 1) - month;
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < day)) {
    age -= 1;
  }

  if (age < 18) {
    return {
      valid: false,
      reason: 'underage',
      age,
      message: 'ขออภัย เนื้อหานี้สงวนไว้สำหรับผู้ที่มีอายุครบ 18 ปีบริบูรณ์ขึ้นไป',
    };
  }

  return { valid: true, age };
}

export function parseMaturePreferenceFromValues(rawMode, rawMeta, nowMs = Date.now()) {
  const mode = normalizeMatureMode(rawMode);
  if (mode === MATURE_MODES.HIDDEN) {
    return { ...HIDDEN_MATURE_STATE };
  }

  const showPosters = shouldRevealMaturePosters(mode);
  const onlyMature = mode === MATURE_MODES.ONLY;
  const meta = typeof rawMeta === 'string' ? rawMeta.trim() : '';
  if (meta.startsWith('1h:')) {
    const expiresAt = Number(meta.slice(3));
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) {
      return { ...HIDDEN_MATURE_STATE, expired: true };
    }
    return {
      mode,
      showInFeed: true,
      onlyMature,
      showPosters,
      duration: MATURE_UNLOCK_DURATIONS.ONE_HOUR,
      expiresAt,
      expired: false,
    };
  }

  if (meta === MATURE_UNLOCK_DURATIONS.DEVICE) {
    return {
      mode,
      showInFeed: true,
      onlyMature,
      showPosters,
      duration: MATURE_UNLOCK_DURATIONS.DEVICE,
      expiresAt: null,
      expired: false,
    };
  }

  return {
    mode,
    showInFeed: true,
    onlyMature,
    showPosters,
    duration: MATURE_UNLOCK_DURATIONS.SESSION,
    expiresAt: null,
    expired: false,
  };
}

function getCookieFromString(cookieString, name) {
  if (!cookieString || typeof cookieString !== 'string') return '';
  const prefix = `${name}=`;
  const parts = cookieString.split(';');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    if (part.startsWith(prefix)) {
      return decodeURIComponent(part.slice(prefix.length));
    }
  }
  return '';
}

export function readMaturePreferenceFromCookieString(cookieString, nowMs = Date.now()) {
  const rawMode = getCookieFromString(cookieString, MATURE_FEED_COOKIE);
  const rawMeta = getCookieFromString(cookieString, MATURE_META_COOKIE);
  return parseMaturePreferenceFromValues(rawMode, rawMeta, nowMs);
}

export function readMaturePreferenceFromCookieStore(cookieStore, nowMs = Date.now()) {
  if (!cookieStore || typeof cookieStore.get !== 'function') {
    return { ...HIDDEN_MATURE_STATE };
  }
  const rawMode = cookieStore.get(MATURE_FEED_COOKIE)?.value || '';
  const rawMeta = cookieStore.get(MATURE_META_COOKIE)?.value || '';
  return parseMaturePreferenceFromValues(rawMode, rawMeta, nowMs);
}

function writeBrowserCookie(name, value, maxAgeSeconds) {
  if (typeof document === 'undefined') return;
  const secureAttr = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  const maxAgeAttr = typeof maxAgeSeconds === 'number' ? `; Max-Age=${maxAgeSeconds}` : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/${maxAgeAttr}; SameSite=Lax${secureAttr}`;
}

export function clearFeedClientCache() {
  if (typeof window === 'undefined') return;
  try {
    if (window[FEED_CACHE_KEY]) {
      window[FEED_CACHE_KEY] = {
        ...window[FEED_CACHE_KEY],
        videos: null,
        playlists: null,
        fetchedAt: 0,
      };
    }
  } catch {}
}

function broadcastMaturePreferenceChange() {
  if (typeof window === 'undefined') return;
  clearFeedClientCache();
  try {
    localStorage.setItem(MATURE_SYNC_STORAGE_KEY, String(Date.now()));
  } catch {}
  try {
    window.dispatchEvent(new Event(MATURE_CHANGE_EVENT));
  } catch {}
}

export function readMatureDisplayPreference(nowMs = Date.now()) {
  if (typeof document === 'undefined') return { ...HIDDEN_MATURE_STATE };
  const parsed = readMaturePreferenceFromCookieString(document.cookie, nowMs);
  if (parsed.expired) {
    // Clean up expired 1h cookies so subsequent server requests stay in sync immediately.
    writeBrowserCookie(MATURE_FEED_COOKIE, '', 0);
    writeBrowserCookie(MATURE_META_COOKIE, '', 0);
    writeBrowserCookie(POSTER_PREFERENCE, '0', 0);
    try {
      localStorage.removeItem(POSTER_PREFERENCE);
    } catch {}
    return { ...HIDDEN_MATURE_STATE };
  }
  return parsed;
}

export function saveMatureDisplayPreference(rawMode, rawDuration = MATURE_UNLOCK_DURATIONS.SESSION, options = {}) {
  const mode = normalizeMatureMode(rawMode);
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();

  if (mode === MATURE_MODES.HIDDEN) {
    writeBrowserCookie(MATURE_FEED_COOKIE, '', 0);
    writeBrowserCookie(MATURE_META_COOKIE, '', 0);
    writeBrowserCookie(POSTER_PREFERENCE, '0', 0);
    try {
      localStorage.removeItem(POSTER_PREFERENCE);
    } catch {}
    broadcastMaturePreferenceChange();
    return { ...HIDDEN_MATURE_STATE };
  }

  const duration = normalizeUnlockDuration(rawDuration);
  let maxAgeSeconds;
  let metaValue;
  let expiresAt = null;

  if (duration === MATURE_UNLOCK_DURATIONS.ONE_HOUR) {
    const customExpires = typeof options.expiresAt === 'number' && options.expiresAt > nowMs
      ? options.expiresAt
      : nowMs + MATURE_ONE_HOUR_MS;
    expiresAt = customExpires;
    maxAgeSeconds = Math.max(1, Math.ceil((expiresAt - nowMs) / 1000));
    metaValue = `1h:${expiresAt}`;
  } else if (duration === MATURE_UNLOCK_DURATIONS.DEVICE) {
    maxAgeSeconds = MATURE_DEVICE_MAX_AGE_SEC;
    metaValue = MATURE_UNLOCK_DURATIONS.DEVICE;
  } else {
    // Session cookie: intentionally omit Max-Age so closing the browser resets to hidden.
    maxAgeSeconds = undefined;
    metaValue = MATURE_UNLOCK_DURATIONS.SESSION;
  }

  const showPosters = shouldRevealMaturePosters(mode);
  const onlyMature = mode === MATURE_MODES.ONLY;

  writeBrowserCookie(MATURE_FEED_COOKIE, mode, maxAgeSeconds);
  writeBrowserCookie(MATURE_META_COOKIE, metaValue, maxAgeSeconds);

  if (showPosters) {
    writeBrowserCookie(POSTER_PREFERENCE, '1', maxAgeSeconds);
  } else {
    writeBrowserCookie(POSTER_PREFERENCE, '0', 0);
  }

  try {
    // Never leave legacy localStorage=1 behind for session/timed unlocks.
    localStorage.removeItem(POSTER_PREFERENCE);
  } catch {}

  broadcastMaturePreferenceChange();

  return {
    mode,
    showInFeed: true,
    onlyMature,
    showPosters,
    duration,
    expiresAt,
    expired: false,
  };
}

export function clearMatureDisplayPreference() {
  return saveMatureDisplayPreference(MATURE_MODES.HIDDEN);
}

export function formatMatureUnlockSummary(pref, nowMs = Date.now()) {
  if (!pref || !pref.showInFeed) return 'ซ่อนจากฟีดทั้งหมด';
  if (pref.duration === MATURE_UNLOCK_DURATIONS.ONE_HOUR && pref.expiresAt) {
    const diffMs = Math.max(0, pref.expiresAt - nowMs);
    const mins = Math.min(60, Math.ceil(diffMs / 60000));
    if (mins <= 1) return 'เหลือน้อยกว่า 1 นาที';
    return `เหลืออีก ${mins} นาที`;
  }
  if (pref.duration === MATURE_UNLOCK_DURATIONS.DEVICE) {
    return 'เปิดไว้บนอุปกรณ์นี้';
  }
  return 'เฉพาะเซสชันนี้';
}

export function syncPosterPreferenceCookie(enabled) {
  if (enabled) {
    writeBrowserCookie(POSTER_PREFERENCE, '1', MATURE_DEVICE_MAX_AGE_SEC);
  } else {
    writeBrowserCookie(POSTER_PREFERENCE, '0', 0);
    writeBrowserCookie(MATURE_FEED_COOKIE, '', 0);
    writeBrowserCookie(MATURE_META_COOKIE, '', 0);
  }
}

export function savePosterPreference(enabled) {
  return saveMatureDisplayPreference(
    enabled ? MATURE_MODES.VISIBLE : MATURE_MODES.HIDDEN,
    MATURE_UNLOCK_DURATIONS.DEVICE
  );
}
