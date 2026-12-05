'use client';

import { useSyncExternalStore } from 'react';

const SETTINGS_KEY = 'tubelock_settings';
const ACTIVE_PREVIEW_LISTENERS = new Map();
let activePreviewOwner = null;
let activePreviewSource = null; // 'desktop' | 'mobile' | null

// Client-side session cache & in-flight request deduplication for resolved preview payloads
const previewPayloadCache = new Map();
const previewInFlightClient = new Map();
const PAYLOAD_POSITIVE_TTL_MS = 10 * 60 * 1000;
const PAYLOAD_NEGATIVE_TTL_MS = 2 * 60 * 1000;

function makePreviewCacheKey(videoId, unmasked = false) {
  return `${String(videoId || '')}:${unmasked ? 'u1' : 'u0'}`;
}

export function getCachedPreviewPayload(videoId, { unmasked = false } = {}) {
  const key = makePreviewCacheKey(videoId, unmasked);
  const entry = previewPayloadCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    previewPayloadCache.delete(key);
    return null;
  }
  return entry.data;
}

export function invalidatePreviewPayload(videoId) {
  const prefix = `${String(videoId || '')}:`;
  for (const key of previewPayloadCache.keys()) {
    if (key.startsWith(prefix)) previewPayloadCache.delete(key);
  }
  for (const key of previewInFlightClient.keys()) {
    if (key.startsWith(prefix)) previewInFlightClient.delete(key);
  }
}

/**
 * Fetches (and caches/deduplicates) the single-shot preview payload (`mp4` / `hls` / `direct_mp4`)
 * from `/api/videos/[id]/preview?format=json`.
 */
export function fetchVideoPreviewClient(
  videoId,
  { unmasked = false, forceFresh = false, signal } = {}
) {
  const idStr = String(videoId || '');
  if (!idStr) return Promise.resolve({ available: false });

  const key = makePreviewCacheKey(idStr, unmasked);
  if (forceFresh) {
    previewPayloadCache.delete(key);
  } else {
    const cached = getCachedPreviewPayload(idStr, { unmasked });
    if (cached) return Promise.resolve(cached);
    const inflight = previewInFlightClient.get(key);
    if (inflight && inflight.signal === signal && !signal?.aborted) return inflight.promise;
  }

  const query = new URLSearchParams({ format: 'json' });
  if (unmasked) query.set('unmasked', '1');
  if (forceFresh) query.set('fresh', '1');

  const promise = fetch(`/api/videos/${encodeURIComponent(idStr)}/preview?${query.toString()}`, {
    method: 'GET',
    cache: 'no-store',
    priority: 'low',
    signal,
  })
    .then(async (res) => {
      if (res.status === 401 || res.status === 403) {
        return { available: false, forbidden: true };
      }
      if (!res.ok) return { available: false };
      const data = await res.json().catch(() => null);
      if (!signal?.aborted && data && typeof data === 'object') {
        previewPayloadCache.set(key, {
          data,
          expiresAt: Date.now() + (data.available ? PAYLOAD_POSITIVE_TTL_MS : PAYLOAD_NEGATIVE_TTL_MS),
        });
        return data;
      }
      return { available: false };
    })
    .catch(() => ({ available: false }))
    .finally(() => {
      if (previewInFlightClient.get(key)?.promise === promise) {
        previewInFlightClient.delete(key);
      }
    });

  previewInFlightClient.set(key, { promise, signal });
  return promise;
}

function changeActivePreview(ownerId, source) {
  const previousOwner = activePreviewOwner;
  activePreviewOwner = ownerId;
  activePreviewSource = source;
  if (previousOwner === ownerId) return;

  for (const changedOwner of [previousOwner, ownerId]) {
    ACTIVE_PREVIEW_LISTENERS.get(changedOwner)?.forEach((listener) => listener());
  }
}

export function claimActivePreview(ownerId, source = 'desktop') {
  if (activePreviewOwner === ownerId && activePreviewSource === source) return;
  changeActivePreview(ownerId, source);
}

export function releaseActivePreview(ownerId) {
  if (activePreviewOwner !== ownerId) return;
  changeActivePreview(null, null);
}

export function clearAllActivePreviews() {
  if (activePreviewOwner === null) return;
  changeActivePreview(null, null);
}

export function useIsActivePreviewOwner(ownerId) {
  return useSyncExternalStore(
    (onStoreChange) => {
      const listeners = ACTIVE_PREVIEW_LISTENERS.get(ownerId) ?? new Set();
      ACTIVE_PREVIEW_LISTENERS.set(ownerId, listeners);
      listeners.add(onStoreChange);
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0) ACTIVE_PREVIEW_LISTENERS.delete(ownerId);
      };
    },
    () => activePreviewOwner === ownerId,
    () => false
  );
}

/**
 * Resolves the active preview interaction mode:
 * - 'off':     disabled in settings, reduced motion, Save-Data, or 2g/slow-2g network
 * - 'desktop': fine-pointer hover device (triggers on thumbnail hover)
 * - 'mobile':  touch/coarse-pointer device (triggers on YouTube-style scroll-stop centered card)
 */
function readFeedPreviewModeSnapshot() {
  if (typeof window === 'undefined') return 'off';
  try {
    if (typeof window.matchMedia === 'function') {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'off';
    }
    const conn = navigator?.connection;
    if (conn?.saveData) return 'off';
    if (conn?.effectiveType && (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g')) {
      return 'off';
    }
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.hover_preview === false) return 'off';
    }
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches
    ) {
      return 'desktop';
    }
    return 'mobile';
  } catch {
    return 'desktop';
  }
}

function subscribeFeedPreviewMode(onStoreChange) {
  if (typeof window === 'undefined') return () => {};
  const mqlHover = typeof window.matchMedia === 'function'
    ? window.matchMedia('(hover: hover) and (pointer: fine)')
    : null;
  const mqlMotion = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const conn = navigator?.connection;

  window.addEventListener('storage', onStoreChange);
  mqlHover?.addEventListener?.('change', onStoreChange);
  mqlMotion?.addEventListener?.('change', onStoreChange);
  conn?.addEventListener?.('change', onStoreChange);

  return () => {
    window.removeEventListener('storage', onStoreChange);
    mqlHover?.removeEventListener?.('change', onStoreChange);
    mqlMotion?.removeEventListener?.('change', onStoreChange);
    conn?.removeEventListener?.('change', onStoreChange);
  };
}

export function useFeedPreviewMode() {
  return useSyncExternalStore(
    subscribeFeedPreviewMode,
    readFeedPreviewModeSnapshot,
    () => 'off'
  );
}

const DESKTOP_SETTLE_MS = 140;
const desktopTargets = new Map();
let desktopPointer = null;
let desktopCandidate = null;
let desktopFrame = null;
let desktopTimer = null;

function desktopOwnerAtPointer() {
  if (!desktopPointer || document.hidden || !document.hasFocus()) return null;
  const hit = document.elementFromPoint(desktopPointer.x, desktopPointer.y);
  const card = hit?.closest('[data-hover-preview-card]');
  const ownerId = desktopTargets.get(card);
  if (!ownerId || card.getAttribute('data-hover-preview-card') !== 'enabled') return null;

  const control = hit.closest('a, button, input, select, textarea, [role="button"], [role="menu"]');
  return !control || control.hasAttribute('data-video-card-link') ? ownerId : null;
}

function stopDesktopPreview() {
  if (desktopFrame !== null) cancelAnimationFrame(desktopFrame);
  if (desktopTimer !== null) clearTimeout(desktopTimer);
  desktopFrame = null;
  desktopTimer = null;
  desktopCandidate = null;
  if (activePreviewSource === 'desktop') clearAllActivePreviews();
}

function checkDesktopPreview() {
  desktopFrame = null;
  const next = desktopOwnerAtPointer();
  if (next === desktopCandidate) return;

  stopDesktopPreview();
  desktopCandidate = next;
  if (!next) return;
  if (activePreviewSource === 'mobile') clearAllActivePreviews();
  desktopTimer = setTimeout(() => {
    desktopTimer = null;
    if (desktopOwnerAtPointer() === next) claimActivePreview(next, 'desktop');
    else desktopCandidate = null;
  }, DESKTOP_SETTLE_MS);
}

export function scheduleDesktopPreview() {
  if (desktopPointer && desktopFrame === null) desktopFrame = requestAnimationFrame(checkDesktopPreview);
}

function handleDesktopPointer(event) {
  if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
  if (event.buttons) return;
  desktopPointer = { x: event.clientX, y: event.clientY };
  scheduleDesktopPreview();
}

function handlePreviewPointerDown(event) {
  if (event.pointerType === 'touch') desktopPointer = null;
  stopDesktopPreview();
}

function handleDesktopPointerOut(event) {
  if (event.relatedTarget || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return;
  desktopPointer = null;
  stopDesktopPreview();
}

function handleDesktopVisibility() {
  if (document.hidden) stopDesktopPreview();
  else scheduleDesktopPreview();
}

export function registerDesktopPreviewTarget(ownerId, element) {
  if (!element) return () => {};
  desktopTargets.set(element, ownerId);
  if (desktopTargets.size === 1) {
    window.addEventListener('pointermove', handleDesktopPointer, { passive: true });
    window.addEventListener('pointerover', handleDesktopPointer, { passive: true });
    window.addEventListener('pointerout', handleDesktopPointerOut, { passive: true });
    window.addEventListener('pointerdown', handlePreviewPointerDown, { capture: true, passive: true });
    window.addEventListener('scroll', scheduleDesktopPreview, { capture: true, passive: true });
    window.addEventListener('resize', scheduleDesktopPreview);
    window.addEventListener('focus', scheduleDesktopPreview);
    window.addEventListener('blur', stopDesktopPreview);
    document.addEventListener('visibilitychange', handleDesktopVisibility);
  }
  scheduleDesktopPreview();

  return () => {
    desktopTargets.delete(element);
    if (desktopCandidate === ownerId) stopDesktopPreview();
    if (desktopTargets.size > 0) {
      scheduleDesktopPreview();
      return;
    }
    desktopPointer = null;
    stopDesktopPreview();
    window.removeEventListener('pointermove', handleDesktopPointer);
    window.removeEventListener('pointerover', handleDesktopPointer);
    window.removeEventListener('pointerout', handleDesktopPointerOut);
    window.removeEventListener('pointerdown', handlePreviewPointerDown, true);
    window.removeEventListener('scroll', scheduleDesktopPreview, true);
    window.removeEventListener('resize', scheduleDesktopPreview);
    window.removeEventListener('focus', scheduleDesktopPreview);
    window.removeEventListener('blur', stopDesktopPreview);
    document.removeEventListener('visibilitychange', handleDesktopVisibility);
  };
}

// ==========================================
// Shared Mobile Scroll-Stop Viewport Coordinator (YouTube Mobile Style)
// Single IntersectionObserver + passive scroll listener shared across all cards.
// ==========================================
const MOBILE_SETTLE_MS = 380;
const MOBILE_SUPPRESS_LISTENERS = new Set();
const mobileSuppressReasons = new Set();
const mobileRegistry = new Map(); // ownerId -> { element, ratio }
const elementToOwner = new WeakMap();
let mobileObserver = null;
let mobileSettleTimer = null;
let mobileSettleAt = 0;
let mobileListenersAttached = false;

function isOnWatchRoute() {
  return typeof window !== 'undefined' && Boolean(window.location?.pathname?.startsWith('/watch'));
}

export function isMobilePreviewSuppressed() {
  return mobileSuppressReasons.size > 0 || isOnWatchRoute();
}

function notifyMobileSuppressListeners() {
  for (const listener of MOBILE_SUPPRESS_LISTENERS) {
    try {
      listener();
    } catch {}
  }
}

export function setMobilePreviewSuppressed(reason, suppressed) {
  const key = String(reason || 'default');
  const had = mobileSuppressReasons.has(key);
  if (suppressed) {
    mobileSuppressReasons.add(key);
    stopMobileFeedPreview();
    if (!had) notifyMobileSuppressListeners();
  } else if (had) {
    mobileSuppressReasons.delete(key);
    notifyMobileSuppressListeners();
    if (!isMobilePreviewSuppressed() && mobileRegistry.size > 0) {
      scheduleMobileSettle();
    }
  }
}

export function useIsMobilePreviewSuppressed() {
  return useSyncExternalStore(
    (onStoreChange) => {
      MOBILE_SUPPRESS_LISTENERS.add(onStoreChange);
      return () => MOBILE_SUPPRESS_LISTENERS.delete(onStoreChange);
    },
    () => isMobilePreviewSuppressed(),
    () => false
  );
}

function pickBestMobileCard() {
  if (typeof window === 'undefined' || document.hidden) return;
  if (desktopPointer || readFeedPreviewModeSnapshot() !== 'mobile' || isMobilePreviewSuppressed()) {
    if (activePreviewSource === 'mobile') clearAllActivePreviews();
    return;
  }

  const vh = window.innerHeight || 1;
  // Natural mobile eye focus sits slightly above geometric center (~42% from top)
  const focusY = vh * 0.42;
  let bestOwner = null;
  let bestDistance = Infinity;

  for (const [ownerId, entry] of mobileRegistry.entries()) {
    if (!entry.element || !entry.element.isConnected) continue;
    if (entry.ratio < 0.7) continue;
    const rect = entry.element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= 0 || rect.top >= vh) continue;
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(vh, rect.bottom);
    const liveRatio = Math.max(0, visibleBottom - visibleTop) / rect.height;
    if (liveRatio < 0.7) continue;
    const centerY = rect.top + rect.height / 2;
    const distance = Math.abs(centerY - focusY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestOwner = ownerId;
    }
  }

  if (bestOwner) {
    claimActivePreview(bestOwner, 'mobile');
  } else if (activePreviewSource === 'mobile') {
    clearAllActivePreviews();
  }
}

function finishMobileSettle() {
  mobileSettleTimer = null;
  const remaining = mobileSettleAt - performance.now();
  if (remaining > 0) {
    mobileSettleTimer = setTimeout(finishMobileSettle, remaining);
  } else {
    pickBestMobileCard();
  }
}

function scheduleMobileSettle() {
  if (isMobilePreviewSuppressed()) {
    stopMobileFeedPreview();
    return;
  }
  // Keep one timer during a scroll burst. Only the idle deadline moves.
  mobileSettleAt = performance.now() + MOBILE_SETTLE_MS;
  mobileSettleTimer ??= setTimeout(finishMobileSettle, MOBILE_SETTLE_MS);
}

export function stopMobileFeedPreview() {
  if (mobileSettleTimer !== null) {
    clearTimeout(mobileSettleTimer);
    mobileSettleTimer = null;
  }
  if (activePreviewSource === 'mobile') clearAllActivePreviews();
}

function handleMobileScrollOrTouch() {
  if (activePreviewSource === 'mobile') {
    clearAllActivePreviews();
  }
  scheduleMobileSettle();
}

function handleMobileVisibility() {
  if (document.hidden) {
    stopMobileFeedPreview();
  } else if (mobileRegistry.size > 0) {
    scheduleMobileSettle();
  }
}

function ensureMobileCoordinator() {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
  if (!mobileObserver) {
    mobileObserver = new IntersectionObserver(
      (entries) => {
        for (const ioEntry of entries) {
          const ownerId = elementToOwner.get(ioEntry.target);
          if (!ownerId) continue;
          const rec = mobileRegistry.get(ownerId);
          if (!rec) continue;
          rec.ratio = ioEntry.isIntersecting ? ioEntry.intersectionRatio : 0;
          if (rec.ratio < 0.5 && activePreviewOwner === ownerId && activePreviewSource === 'mobile') {
            releaseActivePreview(ownerId);
          }
        }
        if (mobileRegistry.size > 0 && !mobileSettleTimer) {
          scheduleMobileSettle();
        }
      },
      { threshold: [0, 0.5, 0.7, 0.85, 1] }
    );
  }

  if (!mobileListenersAttached) {
    mobileListenersAttached = true;
    window.addEventListener('scroll', handleMobileScrollOrTouch, { passive: true });
    window.addEventListener('touchmove', handleMobileScrollOrTouch, { passive: true });
    window.addEventListener('resize', handleMobileScrollOrTouch, { passive: true });
    document.addEventListener('visibilitychange', handleMobileVisibility);
  }
}

function teardownMobileCoordinatorIfEmpty() {
  if (mobileRegistry.size > 0) return;
  stopMobileFeedPreview();
  if (mobileObserver) {
    mobileObserver.disconnect();
    mobileObserver = null;
  }
  if (mobileListenersAttached && typeof window !== 'undefined') {
    mobileListenersAttached = false;
    window.removeEventListener('scroll', handleMobileScrollOrTouch);
    window.removeEventListener('touchmove', handleMobileScrollOrTouch);
    window.removeEventListener('resize', handleMobileScrollOrTouch);
    document.removeEventListener('visibilitychange', handleMobileVisibility);
  }
}

export function registerMobilePreviewTarget(ownerId, element) {
  if (!ownerId || !element) return () => {};
  ensureMobileCoordinator();
  if (!mobileObserver) return () => {};

  mobileRegistry.set(ownerId, { element, ratio: 0 });
  elementToOwner.set(element, ownerId);
  mobileObserver.observe(element);

  return () => {
    const existing = mobileRegistry.get(ownerId);
    if (existing?.element) {
      try { mobileObserver?.unobserve(existing.element); } catch {}
    }
    mobileRegistry.delete(ownerId);
    if (activePreviewOwner === ownerId && activePreviewSource === 'mobile') {
      releaseActivePreview(ownerId);
    }
    teardownMobileCoordinatorIfEmpty();
  };
}
