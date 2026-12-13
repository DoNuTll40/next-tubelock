'use client';

import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo } from 'react';
import { SettingsLink } from '@/components/settings/MobileSettingsNavigation';
import { motion, AnimatePresence } from 'framer-motion';
import VideoCard from '@/components/VideoCard';
import VideoUploadBadge from '@/components/VideoUploadBadge';
import CategoryChips from '@/components/CategoryChips';
import MatureFeedFlameIcon from '@/components/icons/MatureFeedFlameIcon';
import { AnimatedTabPanel } from '@/components/ui/AnimatedTabs';
import FeedSkeleton from '@/components/FeedSkeleton';
import { ArrowLeft, Eye, EyeOff, Film, Loader2, LockKeyhole } from 'lucide-react';
import { formatResolutionBadge, isMatureVideo } from '@/lib/videoUtils';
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
  return Array.isArray(cache?.videos) && cache.videos.length > 0 &&
    cache.matureMode === matureMode && Date.now() - (cache.fetchedAt || 0) < FEED_CACHE_FRESH_MS;
}

function writeFeedCache(patch) {
  if (typeof window === 'undefined') return;
  window[FEED_CACHE_KEY] = {
    ...(window[FEED_CACHE_KEY] || { videos: null, fetchedAt: 0, scrollY: 0, category: 'all', matureMode: MATURE_MODES.HIDDEN }),
    ...patch,
  };
}

export default function HomeFeed({ initialFeed }) {
  const { isMobile, overrideMode } = useViewMode();
  const session = useSession();
  const viewerId = session?.id;
  const maturePref = useMaturePreference();
  const [videos, setVideos] = useState(() => {
    const cache = readFeedCache();
    const currentMode = readMatureDisplayPreference().mode;
    if (initialFeed ? isFeedCacheFresh(cache, currentMode) : Array.isArray(cache?.videos) && cache.matureMode === currentMode) {
      return cache.videos;
    }
    return initialFeed?.videos ?? [];
  });
  const [loading, setLoading] = useState(() => {
    const cache = readFeedCache();
    const currentMode = readMatureDisplayPreference().mode;
    return !initialFeed && !(Array.isArray(cache?.videos) && cache?.matureMode === currentMode);
  });
  const [activeCategory, setActiveCategory] = useState(() => readFeedCache()?.category || 'all');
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
    writeFeedCache({ category: activeCategory });
  }, [activeCategory]);

  // Restore exact scroll position when returning to cached Home feed (runs after Next.js route-commit scroll reset)
  useLayoutEffect(() => {
    const cache = readFeedCache();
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
  }, []);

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

  const loadData = useCallback(async (showSkeleton = false) => {
    try {
      if (showSkeleton) {
        setLoading(true);
      }
      const modeSnapshot = readMatureDisplayPreference().mode;
      const res = await fetch('/api/videos', { cache: 'no-store' });
      const json = await res.json();
      const nextVideos = json?.data || [];
      writeFeedCache({ videos: nextVideos, fetchedAt: Date.now(), matureMode: modeSnapshot });
      setVideos(nextVideos);
    } catch (err) {
      console.error('Failed to load feed videos:', err);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
      setPullY(0);
    }
  }, []);

  useEffect(() => {
    const cache = readFeedCache();
    const currentMode = readMatureDisplayPreference().mode;
    if (isFeedCacheFresh(cache, currentMode)) return;

    if (initialFeed?.matureMode === currentMode) {
      writeFeedCache({ videos: initialFeed.videos, fetchedAt: Date.now(), matureMode: currentMode });
      return;
    }

    const timer = setTimeout(() => {
      loadData(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [initialFeed, loadData]);

  // Immediately refresh the feed when mature feed mode changes (Quick-Hide, Settings, other tab, or 1h auto-relock)
  useEffect(() => {
    const onMatureChange = (event) => {
      if (event?.type === 'storage' && event?.key && event.key !== MATURE_SYNC_STORAGE_KEY) {
        return;
      }
      const nextPref = readMatureDisplayPreference();
      if (!nextPref.showInFeed) {
        setVideos((prev) => prev.filter((v) => !isMatureVideo(v)));
      } else if (nextPref.onlyMature) {
        setVideos((prev) => prev.filter((v) => isMatureVideo(v)));
      }
      loadData(false);
    };

    window.addEventListener(MATURE_CHANGE_EVENT, onMatureChange);
    window.addEventListener('storage', onMatureChange);
    return () => {
      window.removeEventListener(MATURE_CHANGE_EVENT, onMatureChange);
      window.removeEventListener('storage', onMatureChange);
    };
  }, [loadData]);

  const handleQuickHideMature = useCallback(() => {
    setVideos((prev) => prev.filter((v) => !isMatureVideo(v)));
    maturePref.hideNow();
  }, [maturePref]);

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
      loadData(false);
    } else {
      setPullY(0);
    }
  };

  // Filter videos by category chip
  const filteredVideos = useMemo(() => {
    if (!Array.isArray(videos)) return [];
    if (activeCategory === 'all') return videos;

    return videos.filter((v) => {
      const res = formatResolutionBadge(v.resolution);
      const codec = (v.codec || '').toLowerCase();
      const vCat = (v.category || '').toLowerCase();
      const vTags = Array.isArray(v.tags) ? v.tags.map((t) => String(t).toLowerCase()) : [];
      const titleLower = (v.title || '').toLowerCase();

      // Content categories
      if (activeCategory === 'shorts') {
        return vCat === 'shorts' || vTags.includes('shorts') || (v.resolution && v.resolution.includes('Vertical')) || titleLower.includes('#shorts');
      }
      if (activeCategory === 'music') {
        return vCat === 'music' || vTags.includes('music') || vTags.includes('เพลง') || titleLower.includes('mv') || titleLower.includes('เพลง') || titleLower.includes('official');
      }
      if (activeCategory === 'entertainment') {
        return vCat === 'entertainment' || vTags.includes('entertainment') || vTags.includes('บันเทิง');
      }
      if (activeCategory === 'gaming') {
        return vCat === 'gaming' || vTags.includes('gaming') || vTags.includes('เกม');
      }
      if (activeCategory === 'tech') {
        return vCat === 'tech' || vTags.includes('tech') || vTags.includes('ไอที') || vTags.includes('code');
      }
      if (activeCategory === 'education') {
        return vCat === 'education' || vTags.includes('education') || vTags.includes('การศึกษา');
      }

      // Technical categories
      if (activeCategory === 'hls') return v.source_type === 'hls';
      if (activeCategory === 'direct') return v.source_type === 'file';
      if (activeCategory === '4k') return res === '4K';
      if (activeCategory === '2k') return res === '2K';
      if (activeCategory === '1080p') return res === '1080p';
      if (activeCategory === '720p') return res === '720p';
      if (activeCategory === 'av1') return codec.includes('av1') || codec.includes('av01');
      if (activeCategory === 'hevc') return codec.includes('hevc') || codec.includes('h265') || codec.includes('hvc1');
      if (activeCategory === 'h264') return codec.includes('h264') || codec.includes('avc1');
      if (activeCategory === 'large') return Number(v.file_size_bytes || 0) > 100 * 1024 * 1024;
      return true;
    });
  }, [videos, activeCategory]);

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
        onSelectCategory={setActiveCategory}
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
      <AnimatedTabPanel value={activeCategory} behavior="filter" className="px-1 sm:px-6 py-2 flex-1">
        {loading ? (
          /* SKELETON LOADING GRID with GSAP Shimmer Wave */
          <FeedSkeleton count={8} />
        ) : filteredVideos.length === 0 ? (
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
                  onClick={() => setActiveCategory('all')}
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
            overrideMode === 'mobile'
              ? 'grid-cols-1 gap-y-5 max-w-xl mx-auto'
              : overrideMode === 'desktop'
                ? 'grid-cols-2 xl:grid-cols-3 gap-y-4'
                : 'grid-cols-1 gap-y-5 max-w-xl mx-auto md:grid-cols-2 md:gap-y-4 md:max-w-none xl:grid-cols-3'
          }`}>
            {filteredVideos.map((vid, index) => {
              const upload = activeUploads?.get(String(vid.id));
              return (
                <div key={vid.id}>
                  <VideoCard
                    video={vid}
                    prioritizeThumbnail={index === 0}
                    thumbnailOverlay={upload && <VideoUploadBadge upload={upload} />}
                    onDelete={(deletedId) => {
                      setVideos((prev) => prev.filter((v) => v.id !== deletedId));
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
      </AnimatedTabPanel>
    </div>
  );
}
