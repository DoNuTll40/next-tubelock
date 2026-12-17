'use client';

import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo } from 'react';
import { SettingsLink } from '@/components/settings/MobileSettingsNavigation';
import { motion, AnimatePresence } from 'framer-motion';
import VideoCard from '@/components/VideoCard';
import PlaylistCard from '@/components/playlist/PlaylistCard';
import VideoUploadBadge from '@/components/VideoUploadBadge';
import CategoryChips from '@/components/CategoryChips';
import MatureFeedFlameIcon from '@/components/icons/MatureFeedFlameIcon';
import { AnimatedTabPanel } from '@/components/ui/AnimatedTabs';
import FeedSkeleton from '@/components/FeedSkeleton';
import { ArrowLeft, Eye, EyeOff, Film, Loader2, LockKeyhole, X } from 'lucide-react';
import { NEXT_BATCH } from '@/lib/homePagination';
import { interleaveFeedPlaylists } from '@/lib/recommendationEngine';
import { getActiveVideoUpload } from '@/lib/videoUploadProgress';
import {
  FEED_CACHE_KEY,
  formatMatureUnlockSummary,
  MATURE_CHANGE_EVENT,
  MATURE_MODES,
  MATURE_SYNC_STORAGE_KEY,
  readMatureDisplayPreference,
} from '@/lib/posterPreference';
import { useMaturePreference } from '@/lib/usePosterPreference';

import { useViewMode } from '@/context/ViewModeContext';
import { useSession } from '@/context/SessionContext';

// Window-level SPA feed cache + scroll/category restoration (survives route transitions & HMR chunk reloads!)
const FEED_CACHE_FRESH_MS = 10 * 60_000;

function readFeedCache() {
  if (typeof window === 'undefined') return null;
  return window[FEED_CACHE_KEY] || null;
}

function isFeedCacheFresh(cache, matureMode) {
  const hasItems =
    (Array.isArray(cache?.videos) && cache.videos.length > 0) ||
    (Array.isArray(cache?.playlists) && cache.playlists.length > 0);
  return hasItems &&
    cache.matureMode === matureMode && Date.now() - (cache.fetchedAt || 0) < FEED_CACHE_FRESH_MS;
}

function writeFeedCache(patch) {
  if (typeof window === 'undefined') return;
  window[FEED_CACHE_KEY] = {
    ...(window[FEED_CACHE_KEY] || {
      videos: null,
      playlists: null,
      playlistSeed: 1,
      fetchedAt: 0,
      scrollY: 0,
      category: 'all',
      matureMode: MATURE_MODES.HIDDEN,
    }),
    ...patch,
  };
}

export default function HomeFeed({ initialFeed }) {
  const { isMobile, overrideMode } = useViewMode();
  const session = useSession();
  const viewerId = session?.id;
  const maturePref = useMaturePreference();
  const [initial] = useState(() => {
    const cache = readFeedCache();
    if (cache?.viewerId === viewerId && isFeedCacheFresh(cache, readMatureDisplayPreference().mode)) return cache;
    return initialFeed ? { ...initialFeed, category: 'all', viewerId } : null;
  });
  const [feed, setFeed] = useState(initial);
  const [activeCategory, setActiveCategory] = useState(initial?.category || 'all');
  const [feedNotice, setFeedNotice] = useState(null);
  const [phase, setPhase] = useState(initial ? 'idle' : 'loading');
  const loading = phase === 'loading';
  const { videos = [], playlists = [], playlistSeed = 1, remainingIds = [] } = feed || {};
  const sentinel = useRef(null);
  const pending = useRef(null);
  const [uploadSnapshot, setUploadSnapshot] = useState(null);
  const hasManagedVideos = viewerId != null && videos.some((video) => session.isAdmin || String(video.user_id) === String(viewerId));
  const activeUploads = hasManagedVideos && uploadSnapshot?.viewerId === viewerId ? uploadSnapshot.jobs : null;

  useEffect(() => {
    if (!hasManagedVideos) return;

    const controller = new AbortController();
    let timer;
    let hasJobs = true;

    async function refreshUploads() {
      try {
        if (document.hidden) return;
        const response = await fetch('/api/videos/queue?summary=1', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          hasJobs = false;
          setUploadSnapshot(null);
          return;
        }
        if (!response.ok) return;

        const { queue } = await response.json();
        const jobs = new Map();
        for (const item of queue) {
          const upload = getActiveVideoUpload(item.status, item.transcodeProgress);
          if (upload) jobs.set(String(item.id), upload);
        }
        hasJobs = jobs.size > 0;
        if (!controller.signal.aborted) setUploadSnapshot({ viewerId, jobs });
      } catch (error) {
        if (!controller.signal.aborted) console.warn('Failed to load active uploads:', error);
      } finally {
        if (!controller.signal.aborted && hasJobs) timer = setTimeout(refreshUploads, 10_000);
      }
    }

    void refreshUploads();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [hasManagedVideos, viewerId]);

  useEffect(() => {
    if (feed) writeFeedCache({ ...feed, scrollY: readFeedCache()?.scrollY ?? 0 });
  }, [feed]);

  // Restore exact scroll position when returning to cached Home feed (runs after Next.js route-commit scroll reset)
  useLayoutEffect(() => {
    const cache = initial;
    const targetY = cache?.scrollY || 0;
    if (!Array.isArray(cache?.videos) || cache.videos.length === 0 || targetY <= 0) return;

    window.scrollTo(0, targetY);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      window.scrollTo(0, targetY);
      raf2 = requestAnimationFrame(() => {
        window.scrollTo(0, targetY);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [initial]);

  // Save scroll position ONLY on real user scroll while on '/' (never overwrite with 0 during unmount!)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onScroll = () => {
      if (window.location.pathname === '/') {
        writeFeedCache({ scrollY: window.scrollY });
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Pull to Refresh States (Mobile)
  const [pullY, setPullY] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const touchStartY = useRef(0);
  const isPulling = useRef(false);

  const PULL_THRESHOLD = 75;

  const requestFeed = useCallback(async function fetchBatch(category, previous = null, refresh = false) {
    if (previous && pending.current) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    if (!previous && !refresh) {
      setFeed(null);
      writeFeedCache({ videos: null, remainingIds: [], playlists: [], fetchedAt: 0, scrollY: 0 });
    }
    setPhase(previous ? 'more' : refresh ? 'refresh' : 'loading');
    try {
      const params = new URLSearchParams({ home: '1', category });
      if (previous) params.set('ids', previous.remainingIds.slice(0, NEXT_BATCH).join(','));
      const response = await fetch('/api/videos?' + params, {
        cache: 'no-store', signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json();
      if (request.signal.aborted) return;
      if (!Array.isArray(data.videos) || String(data.viewerId ?? '') !== String(viewerId ?? '')) {
        throw new Error('Invalid feed session');
      }
      if (previous && previous.matureMode !== data.matureMode) {
        return fetchBatch(category);
      }
      if (previous) {
        setFeed(current => ({
          ...current,
          videos: current.videos.concat(data.videos),
          remainingIds: current.remainingIds.slice(NEXT_BATCH),
        }));
      } else {
        setFeed({ ...data, category, viewerId, fetchedAt: Date.now() });
        writeFeedCache({ scrollY: 0 });
      }
      setPhase('idle');
    } catch {
      if (!request.signal.aborted) setPhase(previous ? 'moreError' : 'error');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setIsRefreshing(false);
      }
    }
  }, [viewerId]);

  const selectCategory = category => {
    if (category === activeCategory) return;
    setActiveCategory(category);
    requestFeed(category);
  };

  useEffect(() => {
    if (initial && !initial.fetchedAt) writeFeedCache({ fetchedAt: Date.now(), scrollY: 0 });
    const timer = setTimeout(() => {
      if (!pending.current && (!initial || initial.matureMode !== readMatureDisplayPreference().mode)) {
        requestFeed(initial?.category || 'all');
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [initial, requestFeed]);

  useEffect(() => {
    function change(event) {
      if (event.type === 'storage' && event.key && event.key !== MATURE_SYNC_STORAGE_KEY) return;
      requestFeed(activeCategory);
    }
    window.addEventListener(MATURE_CHANGE_EVENT, change);
    window.addEventListener('storage', change);
    return () => {
      window.removeEventListener(MATURE_CHANGE_EVENT, change);
      window.removeEventListener('storage', change);
    };
  }, [activeCategory, requestFeed]);

  useEffect(() => {
    if (!remainingIds.length || phase !== 'idle' || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) requestFeed(activeCategory, feed);
    }, { rootMargin: '0px 0px 800px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [activeCategory, feed, phase, remainingIds.length, requestFeed]);

  const handleQuickHideMature = maturePref.hideNow;

  useEffect(() => {
    if (!feedNotice) return;
    const timer = setTimeout(() => setFeedNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [feedNotice]);

  const handleCopyPlaylistLink = useCallback(async (href) => {
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setFeedNotice({ message: 'คัดลอกลิงก์เพลย์ลิสต์แล้ว' });
    } catch {
      setFeedNotice({ message: 'คัดลอกลิงก์ไม่สำเร็จ', error: true });
    }
  }, []);

  // Touch Handlers for Mobile Pull to Refresh
  const handleTouchStart = (e) => {
    if (e.touches.length === 1 && window.scrollY <= 0 && !isRefreshing) {
      touchStartY.current = e.touches[0].clientY;
      isPulling.current = true;
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length !== 1) {
      cancelPull();
      return;
    }
    if (!isPulling.current || isRefreshing || window.scrollY > 0) return;

    const currentY = e.touches[0].clientY;
    const diff = currentY - touchStartY.current;

    if (diff > 0) {
      const dampedPull = Math.min(diff * 0.45, 110);
      setPullY(dampedPull);
    }
  };

  const cancelPull = () => {
    isPulling.current = false;
    setPullY(0);
  };

  const handleTouchEnd = () => {
    if (!isPulling.current) return;
    isPulling.current = false;

    if (pullY >= PULL_THRESHOLD && !isRefreshing) {
      setIsRefreshing(true);
      setPullY(0);
      requestFeed(activeCategory, null, true);
    } else {
      setPullY(0);
    }
  };

  // Filter public playlists by active category chip
  const filteredPlaylists = useMemo(() => {
    if (!Array.isArray(playlists) || playlists.length === 0) return [];
    if (activeCategory === 'all') return playlists;

    return playlists.filter((pl) => {
      const plCats = Array.isArray(pl.categories)
        ? pl.categories.map((c) => String(c).toLowerCase())
        : [];
      const titleLower = (pl.title || '').toLowerCase();

      if (activeCategory === 'shorts') {
        return plCats.includes('shorts') || titleLower.includes('#shorts') || titleLower.includes('shorts');
      }
      if (activeCategory === 'music') {
        return plCats.includes('music') || titleLower.includes('mv') || titleLower.includes('เพลง') || titleLower.includes('music');
      }
      if (activeCategory === 'entertainment') {
        return plCats.includes('entertainment') || titleLower.includes('บันเทิง');
      }
      if (activeCategory === 'gaming') {
        return plCats.includes('gaming') || titleLower.includes('เกม') || titleLower.includes('game');
      }
      if (activeCategory === 'tech') {
        return plCats.includes('tech') || titleLower.includes('ไอที') || titleLower.includes('tech') || titleLower.includes('code');
      }
      if (activeCategory === 'education') {
        return plCats.includes('education') || titleLower.includes('การศึกษา');
      }
      // Technical single-stream filters (4K, AV1, HLS, etc.) apply only to video cards
      return false;
    });
  }, [playlists, activeCategory]);

  const feedItems = useMemo(() => {
    // Reserve playlist slots against the complete order so existing cards never move on append.
    if (!filteredPlaylists.length) return interleaveFeedPlaylists(videos, [], playlistSeed);
    const ordered = interleaveFeedPlaylists(
      videos.concat(remainingIds.map(id => ({ id }))), filteredPlaylists, playlistSeed
    );
    if (!remainingIds.length) return ordered;
    const boundary = ordered.findIndex(item => item.type === 'video' && item.video.id === remainingIds[0]);
    return ordered.slice(0, boundary);
  }, [videos, remainingIds, filteredPlaylists, playlistSeed]);

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={cancelPull}
      style={{ overscrollBehaviorY: 'contain' }}
      className="flex flex-col w-full min-h-[85vh]"
    >
      {/* Category Chips Bar (YouTube Sticky Filter + Quick-Hide 18+ indicator when active) */}
      <CategoryChips
        activeCategory={activeCategory}
        onSelectCategory={selectCategory}
        rightSlot={
          maturePref.showInFeed ? (
            <div
              className={`inline-flex items-center gap-1 rounded-full border pl-2.5 pr-1 py-1 text-[11px] font-semibold ${
                maturePref.onlyMature
                  ? 'border-rose-500/35 bg-rose-50 text-rose-700 dark:border-rose-400/35 dark:bg-rose-950/50 dark:text-rose-300'
                  : 'border-[#FF7A00]/30 bg-[#FFF3E6] text-[#A84400] dark:border-[#FF963D]/30 dark:bg-[#2B1E14] dark:text-[#FFB067]'
              }`}
            >
              <SettingsLink
                href="/settings?system"
                title="จัดการการแสดงผลเนื้อหา 18+"
                className="inline-flex items-center gap-1.5 hover:opacity-80 transition"
              >
                {maturePref.onlyMature ? (
                  <MatureFeedFlameIcon />
                ) : maturePref.showPosters ? (
                  <Eye aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <LockKeyhole aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="whitespace-nowrap">
                  {maturePref.onlyMature ? 'เฉพาะฟีด 18+' : '18+ ในฟีด'}
                </span>
                <span className="hidden md:inline text-[10px] font-medium opacity-80 whitespace-nowrap">
                  · {formatMatureUnlockSummary(maturePref, maturePref.nowMs)}
                </span>
              </SettingsLink>
              <button
                type="button"
                onClick={handleQuickHideMature}
                aria-label="ซ่อนเนื้อหา 18+ ออกจากฟีดทันที"
                title="ซ่อนเนื้อหา 18+ ออกจากฟีดทันที"
                className={`ml-1 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition active:scale-95 cursor-pointer ${
                  maturePref.onlyMature
                    ? 'bg-rose-600 text-white hover:bg-rose-700'
                    : 'brand-action'
                }`}
              >
                <EyeOff aria-hidden="true" className="w-3 h-3 shrink-0" />
                <span>ซ่อน</span>
              </button>
            </div>
          ) : null
        }
      />

      {/* Pull-to-Refresh Spinner emerging cleanly from underneath Sticky Header (z-35 < Navbar z-40) */}
      <AnimatePresence>
        {(pullY > 6 || isRefreshing) && (
          <div className="fixed top-14 left-0 right-0 z-[35] flex justify-center pointer-events-none">
            <motion.div
              initial={{ y: -44, opacity: 0, scale: 0.7 }}
              animate={{
                y: isRefreshing ? 14 : Math.min(pullY * 0.78, 62) - 24,
                opacity: isRefreshing ? 1 : Math.min(1, pullY / 36),
                scale: isRefreshing ? 1 : Math.max(0.75, Math.min(1, pullY / PULL_THRESHOLD)),
              }}
              exit={{ y: -44, opacity: 0, scale: 0.7 }}
              transition={
                isRefreshing
                  ? { type: 'spring', stiffness: 360, damping: 28 }
                  : { duration: 0.06, ease: 'linear' }
              }
              className="w-10 h-10 rounded-full bg-white dark:bg-[#212121] border border-[#EFECE6] dark:border-white/15 shadow-[0_6px_20px_rgba(0,0,0,0.45)] flex items-center justify-center"
            >
              <Loader2
                className={`w-5 h-5 text-[#FF7A00] ${
                  isRefreshing || pullY >= PULL_THRESHOLD ? 'animate-spin' : ''
                }`}
                style={
                  isRefreshing || pullY >= PULL_THRESHOLD
                    ? undefined
                    : { transform: `rotate(${pullY * 4.5}deg)` }
                }
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Grid View */}
      <AnimatedTabPanel value={activeCategory} behavior="filter" className={isMobile ? 'w-full max-w-xl mx-auto flex-1' : 'px-1 sm:px-6 py-2 flex-1'}>
        {loading ? (
          /* SKELETON LOADING GRID with GSAP Shimmer Wave */
          <FeedSkeleton home count={8} />
        ) : phase === 'error' ? (
          <button className="m-6 text-brand" onClick={() => requestFeed(activeCategory)}>โหลดฟีดไม่สำเร็จ · ลองอีกครั้ง</button>
        ) : feedItems.length === 0 ? (
          <div className={`flex items-start gap-3 px-4 pt-8 pb-12 sm:gap-4 sm:px-2 sm:pt-10 ${isMobile ? 'mx-auto max-w-xl' : ''}`}>
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#FF7A00]/10 text-[#A84400] dark:bg-[#FF963D]/12 dark:text-[#FFB067]">
              <Film aria-hidden="true" className="size-5 stroke-[1.65]" />
            </span>
            <div className="min-w-0 pt-2">
              <h2 className="text-base leading-snug font-semibold text-[#212529] sm:text-lg dark:text-[#F1F1F1]">
                {activeCategory === 'all' ? 'ยังไม่มีวิดีโอในฟีด' : 'ยังไม่มีวิดีโอในหมวดนี้'}
              </h2>
              {activeCategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => selectCategory('all')}
                  className="mt-0.5 -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 text-sm font-medium text-[#A84400] transition-colors hover:bg-[#FF7A00]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF7A00] dark:text-[#FFB067] cursor-pointer"
                >
                  <ArrowLeft aria-hidden="true" className="size-3.5" />
                  ดูวิดีโอทั้งหมด
                </button>
              )}
            </div>
          </div>
        ) : (
          /* YOUTUBE PC & MOBILE RESPONSIVE VIDEO GRID */
          <div className={`grid items-start ${
            isMobile
              ? 'grid-cols-1 gap-2'
              : overrideMode === 'desktop'
                ? 'grid-cols-2 xl:grid-cols-3 gap-y-4'
                : 'grid-cols-1 gap-y-5 max-w-xl mx-auto md:grid-cols-2 md:gap-y-4 md:max-w-none xl:grid-cols-3'
          }`}>
            {feedItems.map((item, index) => {
              if (item.type === 'playlist') {
                return (
                  <div key={item.key}>
                    <PlaylistCard
                      playlist={item.playlist}
                      inFeed
                      onCopyLink={handleCopyPlaylistLink}
                    />
                  </div>
                );
              }
              const vid = item.video;
              const upload = activeUploads?.get(String(vid.id));
              return (
                <div key={item.key}>
                  <VideoCard
                    video={vid}
                    edgeToEdge={isMobile}
                    prioritizeThumbnail={index === 0}
                    thumbnailOverlay={upload && <VideoUploadBadge upload={upload} />}
                    onDelete={(deletedId) => {
                      setFeed(prev => ({ ...prev, videos: prev.videos.filter(v => v.id !== deletedId) }));
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
        {remainingIds.length > 0 && phase !== 'error' && (
          <div ref={sentinel} className={isMobile ? "mt-2 text-center" : "mt-6 text-center"} aria-live="polite">
            {phase === 'more' ? (
              <div role="status">
                <span className="sr-only">กำลังโหลดวิดีโอเพิ่มเติม</span>
                <FeedSkeleton home count={isMobile ? 2 : 6} />
              </div>
            ) : (
              <button type="button" disabled={phase === 'refresh'} onClick={() => requestFeed(activeCategory, feed)}
                className="rounded-full bg-brand/10 px-5 py-2 text-sm font-semibold text-brand">
                {phase === 'moreError' ? 'โหลดไม่สำเร็จ · ลองอีกครั้ง' : 'โหลดวิดีโอเพิ่ม'}
              </button>
            )}
          </div>
        )}
      </AnimatedTabPanel>

      {feedNotice && (
        <div
          role={feedNotice.error ? 'alert' : 'status'}
          className={`fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2 text-xs text-white shadow-lg sm:bottom-6 ${
            feedNotice.error ? 'bg-rose-700' : 'bg-[#212529]'
          }`}
        >
          <span>{feedNotice.message}</span>
          <button
            type="button"
            onClick={() => setFeedNotice(null)}
            aria-label="ปิดการแจ้งเตือน"
            className="shrink-0 cursor-pointer text-white/80 hover:text-white"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
