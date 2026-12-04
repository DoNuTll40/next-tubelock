'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useSession } from '@/context/SessionContext';
import {
  clearMatureDisplayPreference,
  HIDDEN_MATURE_STATE,
  MATURE_CHANGE_EVENT,
  MATURE_MODES,
  MATURE_SYNC_STORAGE_KEY,
  MATURE_UNLOCK_DURATIONS,
  readMatureDisplayPreference,
} from './posterPreference';

let cachedSnapshot = HIDDEN_MATURE_STATE;

function sameMatureState(a, b) {
  return (
    a.mode === b.mode &&
    a.showInFeed === b.showInFeed &&
    a.onlyMature === b.onlyMature &&
    a.showPosters === b.showPosters &&
    a.duration === b.duration &&
    a.expiresAt === b.expiresAt
  );
}

function getClientMatureSnapshot() {
  const next = readMatureDisplayPreference();
  if (!sameMatureState(cachedSnapshot, next)) {
    cachedSnapshot = next;
  }
  return cachedSnapshot;
}

const SERVER_VISIBLE_SNAPSHOT = Object.freeze({
  mode: MATURE_MODES.VISIBLE,
  showInFeed: true,
  onlyMature: false,
  showPosters: true,
  duration: MATURE_UNLOCK_DURATIONS.SESSION,
  expiresAt: null,
  expired: false,
});

function getServerHiddenSnapshot() {
  return HIDDEN_MATURE_STATE;
}

function getServerVisibleSnapshot() {
  return SERVER_VISIBLE_SNAPSHOT;
}

function subscribeMaturePreference(onStoreChange) {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event) => {
    if (event?.key && event.key !== MATURE_SYNC_STORAGE_KEY) return;
    onStoreChange();
  };
  window.addEventListener(MATURE_CHANGE_EVENT, onStoreChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(MATURE_CHANGE_EVENT, onStoreChange);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Subscribes to the current device/session mature content display preference.
 * Automatically handles cross-tab storage sync and timed (1h) auto-relock.
 */
export function useMaturePreference(initialShowPosters = false) {
  const isLoggedIn = Boolean(useSession());
  const snapshot = useSyncExternalStore(
    subscribeMaturePreference,
    getClientMatureSnapshot,
    isLoggedIn && initialShowPosters ? getServerVisibleSnapshot : getServerHiddenSnapshot
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeState = isLoggedIn ? snapshot : HIDDEN_MATURE_STATE;

  // Auto-relock right on time when a 1-hour timed unlock expires, and tick countdown every 30s.
  useEffect(() => {
    if (!isLoggedIn || !activeState.showInFeed || !activeState.expiresAt) return;

    const remainingMs = activeState.expiresAt - Date.now();
    if (remainingMs <= 0) {
      clearMatureDisplayPreference();
      return;
    }

    const expireTimer = setTimeout(() => {
      clearMatureDisplayPreference();
    }, remainingMs + 150);

    const tickInterval = setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);

    return () => {
      clearTimeout(expireTimer);
      clearInterval(tickInterval);
    };
  }, [isLoggedIn, activeState.showInFeed, activeState.expiresAt]);

  const hideNow = useCallback(() => {
    clearMatureDisplayPreference();
  }, []);

  return {
    ...activeState,
    nowMs,
    hideNow,
  };
}

/**
 * Existing hook consumed by video cards, playlists, watch page, etc.
 * Returns true only when logged in, video is mature, and device mode is 'visible'.
 */
export function usePosterPreference(isMature, initiallyEnabled = false) {
  const isLoggedIn = Boolean(useSession());
  const snapshot = useSyncExternalStore(
    subscribeMaturePreference,
    getClientMatureSnapshot,
    isLoggedIn && initiallyEnabled ? getServerVisibleSnapshot : getServerHiddenSnapshot
  );

  const enabled = isLoggedIn && isMature && snapshot.showPosters;

  // Ensure timed 1h poster auto-reveal re-masks on expiry even on non-home pages.
  useEffect(() => {
    if (!enabled || !snapshot.expiresAt) return;
    const remainingMs = snapshot.expiresAt - Date.now();
    if (remainingMs <= 0) {
      clearMatureDisplayPreference();
      return;
    }
    const timer = setTimeout(() => {
      clearMatureDisplayPreference();
    }, remainingMs + 150);
    return () => clearTimeout(timer);
  }, [enabled, snapshot.expiresAt]);

  return enabled;
}
