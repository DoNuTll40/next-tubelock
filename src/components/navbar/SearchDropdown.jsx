'use client';

import VideoThumbnailImage from '@/components/VideoThumbnailImage';
import React, { useState, useEffect, useRef } from 'react';
import { History, Search, X } from 'lucide-react';
import { MATURE_CHANGE_EVENT, MATURE_SYNC_STORAGE_KEY } from '@/lib/posterPreference';
import { useMaturePreference } from '@/lib/usePosterPreference';
import {
  mapSearchSuggestionVideo,
  resolveSearchItemThumbnail,
  RESTRICTED_POSTER,
} from '@/lib/videoUtils';

// Default initial search history matching YouTube style & local database videos
const DEFAULT_HISTORY = [];
const SEARCH_CACHE_TTL_MS = 120 * 1000;
const searchCache = {
  history: null,
  historyAt: 0,
  videos: null,
  videosAt: 0,
  videosMode: null,
};

function updateSearchHistoryCache(items) {
  searchCache.history = items;
  searchCache.historyAt = Date.now();
}

function updateSearchVideosCache(items, mode) {
  searchCache.videos = items;
  searchCache.videosAt = Date.now();
  searchCache.videosMode = mode;
}

export default function SearchDropdown({
  isOpen,
  mobile = false,
  searchQuery,
  onSelectQuery,
  onClose,
  searchContainerRef,
}) {
  const maturePref = useMaturePreference();
  const [history, setHistory] = useState([]);
  const [videos, setVideos] = useState([]);
  const [canScrollMore, setCanScrollMore] = useState(true);
  const [canScrollUp, setCanScrollUp] = useState(false);
  const dropdownRef = useRef(null);
  const scrollContainerRef = useRef(null);

  const checkScroll = () => {
    if (!scrollContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollContainerRef.current;
    setCanScrollUp(scrollTop > 6);
    setCanScrollMore(scrollHeight - scrollTop - clientHeight > 6);
  };

  const getMaskStyle = () => {
    if (canScrollUp && canScrollMore) {
      return 'linear-gradient(to bottom, transparent 0%, black 24px, black calc(100% - 44px), transparent 100%)';
    }
    if (canScrollMore) {
      return 'linear-gradient(to bottom, black 0%, black calc(100% - 44px), transparent 100%)';
    }
    if (canScrollUp) {
      return 'linear-gradient(to bottom, transparent 0%, black 24px, black 100%)';
    }
    return 'none';
  };

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(checkScroll, 60);
    return () => clearTimeout(timer);
  }, [history, videos, searchQuery, isOpen]);

  // Invalidate cached video suggestions immediately if mature visibility changes or expires
  useEffect(() => {
    const invalidate = (event) => {
      if (event?.type === 'storage' && event?.key && event.key !== MATURE_SYNC_STORAGE_KEY) {
        return;
      }
      searchCache.videos = null;
      searchCache.videosAt = 0;
      searchCache.videosMode = null;
      setVideos([]);
    };
    window.addEventListener(MATURE_CHANGE_EVENT, invalidate);
    window.addEventListener('storage', invalidate);
    return () => {
      window.removeEventListener(MATURE_CHANGE_EVENT, invalidate);
      window.removeEventListener('storage', invalidate);
    };
  }, []);

  // Lazy-load history & video suggestions ONLY when search dropdown is actually opened (0 DB hits on /watch load!)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const now = Date.now();

    // 1. Instant localStorage / module-cache hydration
    Promise.resolve().then(() => {
      if (cancelled || typeof window === 'undefined') return;
      try {
        const saved = localStorage.getItem('tubelock_search_history');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setHistory(parsed);
            return;
          }
        }
      } catch (_) {}
      setHistory(searchCache.history || DEFAULT_HISTORY);
    });

    // 2. Fetch account-specific search history at most once every 2 minutes
    if (!searchCache.history || now - searchCache.historyAt >= SEARCH_CACHE_TTL_MS) {
      fetch('/api/search/history')
        .then((res) => res.json())
        .then((res) => {
          if (cancelled) return;
          if (res?.success && res.loggedIn && Array.isArray(res.data) && res.data.length > 0) {
            const enrichedDb = res.data.map((item) => {
              if (item.thumbnail) return item;
              const def = DEFAULT_HISTORY.find(
                (d) => d.query.toLowerCase() === item.query.toLowerCase()
              );
              return def?.thumbnail ? { ...item, thumbnail: def.thumbnail } : item;
            });

            const existingQueries = new Set(enrichedDb.map((p) => p.query.toLowerCase()));
            const missingDefaults = DEFAULT_HISTORY.filter(
              (d) => !existingQueries.has(d.query.toLowerCase())
            );
            const merged = [...enrichedDb, ...missingDefaults];
            updateSearchHistoryCache(merged);
            setHistory(merged);
            try {
              localStorage.setItem('tubelock_search_history', JSON.stringify(merged));
            } catch (_) { }
          } else if (res?.success) {
            searchCache.historyAt = Date.now();
          }
        })
        .catch(() => { });
    }

    // 3. Fetch video suggestions at most once every 2 minutes (or immediately when mature mode changes)
    const modeAtFetch = maturePref.mode;
    if (
      !searchCache.videos ||
      searchCache.videosMode !== modeAtFetch ||
      now - searchCache.videosAt >= SEARCH_CACHE_TTL_MS
    ) {
      fetch('/api/videos', { cache: 'no-store' })
        .then((res) => res.json())
        .then((data) => {
          if (!cancelled && data?.data && Array.isArray(data.data)) {
            const mapped = data.data.map(mapSearchSuggestionVideo).filter(Boolean);
            updateSearchVideosCache(mapped, modeAtFetch);
            setVideos(mapped);

            // Heal any legacy localStorage history entries that previously stored RESTRICTED_POSTER
            try {
              const saved = localStorage.getItem('tubelock_search_history');
              const parsed = saved ? JSON.parse(saved) : null;
              if (Array.isArray(parsed) && parsed.some((h) => h?.thumbnail === RESTRICTED_POSTER)) {
                let changed = false;
                const healed = parsed.map((h) => {
                  if (h?.thumbnail !== RESTRICTED_POSTER) return h;
                  const { persistedThumbnail } = resolveSearchItemThumbnail(h, mapped, true);
                  if (persistedThumbnail && persistedThumbnail !== h.thumbnail) {
                    changed = true;
                    return { ...h, thumbnail: persistedThumbnail };
                  }
                  return h;
                });
                if (changed) {
                  updateSearchHistoryCache(healed);
                  setHistory(healed);
                  localStorage.setItem('tubelock_search_history', JSON.stringify(healed));
                }
              }
            } catch (_) {}
          }
        })
        .catch(() => { });
    } else {
      Promise.resolve().then(() => {
        if (!cancelled && searchCache.videos) setVideos(searchCache.videos);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, maturePref.mode]);

  // Save history to localStorage & module cache
  const saveHistory = (newHistory) => {
    updateSearchHistoryCache(newHistory);
    setHistory(newHistory);
    try {
      localStorage.setItem('tubelock_search_history', JSON.stringify(newHistory));
    } catch (_) { }
  };

  // Remove single item from history (Local + Account Database)
  const handleRemoveItem = (e, idToRemove) => {
    e.stopPropagation();
    const itemToRemove = history.find((item) => item.id === idToRemove);
    const updated = history.filter((item) => item.id !== idToRemove);
    saveHistory(updated);

    // Call DELETE API in background to remove from user's account database
    if (itemToRemove) {
      const deleteParams = new URLSearchParams();
      if (itemToRemove.dbId) deleteParams.set('id', String(itemToRemove.dbId));
      deleteParams.set('query', itemToRemove.query);
      fetch(`/api/search/history?${deleteParams.toString()}`, { method: 'DELETE' }).catch(() => { });
    }
  };

  // Click outside listener
  useEffect(() => {
    if (!isOpen || mobile) return;

    const handleClickOutside = (e) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target) &&
        searchContainerRef?.current &&
        !searchContainerRef.current.contains(e.target)
      ) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [isOpen, mobile, onClose, searchContainerRef]);

  if (!isOpen) return null;

  const QueryLabel = mobile ? 'button' : 'div';

  // Filter items based on user query
  const trimmedQuery = searchQuery.trim().toLowerCase();
  let displayedItems = [];

  if (!trimmedQuery) {
    // When input is empty: show recent search history
    displayedItems = history.slice(0, 20);
  } else {
    // When input has text:
    // 1. Matching history items
    const matchingHistory = history.filter((item) =>
      item.query.toLowerCase().includes(trimmedQuery)
    );

    // 2. Matching video titles from database
    const matchingVideos = videos
      .filter((v) => v.title.toLowerCase().includes(trimmedQuery))
      .filter((v) => !matchingHistory.some((h) => h.query.toLowerCase() === v.title.toLowerCase()))
      .map((v) => ({
        id: `vid_${v.id}`,
        videoId: v.id,
        query: v.title,
        thumbnail: v.thumbnail,
        isMature: Boolean(v.isMature),
        isSuggestion: true,
      }));

    displayedItems = [...matchingHistory, ...matchingVideos].slice(0, 15);

    // If still empty, add current typed query as first suggestion
    if (displayedItems.length === 0) {
      displayedItems = [
        {
          id: 'typed_current',
          query: searchQuery,
          thumbnail: null,
          isSuggestion: true,
        },
      ];
    }
  }

  if (displayedItems.length === 0) {
    return mobile ? (
      <div className="flex flex-col items-center gap-3 pt-16 text-sm text-[#70675E] dark:text-[#AAAAAA]">
        <History aria-hidden="true" className="size-7" />
        ยังไม่มีประวัติการค้นหา
      </div>
    ) : null;
  }

  return (
    <div
      ref={dropdownRef}
      className={mobile ? 'min-h-0 flex-1' : 'absolute top-[calc(100%+6px)] left-0 right-0 z-[60] bg-white/98 dark:bg-[#212121]/98 rounded-2xl shadow-[0_16px_36px_rgba(0,0,0,0.45)] overflow-hidden animate-in fade-in zoom-in-95 duration-100 select-none'}
    >
      {/* Scrollable list (Hidden scrollbar + YouTube-style Edge Fade Gradient Mask) */}
      <div
        ref={scrollContainerRef}
        onScroll={checkScroll}
        style={{
          maskImage: getMaskStyle(),
          WebkitMaskImage: getMaskStyle(),
        }}
        className={`py-2.5 px-2.5 overflow-y-auto overflow-x-hidden [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden ${mobile ? 'h-full overscroll-contain' : 'max-h-[min(850px,65vh)]'}`}
      >
        <div className="flex flex-col">
          {displayedItems.map((item) => {
            const isHistoryItem = !item.isSuggestion;
            const { displayThumbnail, persistedThumbnail } = resolveSearchItemThumbnail(
              item,
              videos,
              maturePref.showPosters
            );

            return (
              <div
                key={item.id}
                onClick={() => onSelectQuery(item.query, persistedThumbnail)}
                className="group flex items-center justify-between pl-4 pr-2 min-h-[46px] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer rounded-lg"
              >
                {/* Left: Icon + Query Text */}
                <QueryLabel
                  type={mobile ? 'button' : undefined}
                  className={`flex items-center gap-3.5 flex-1 min-w-0 pr-3 ${mobile ? 'min-h-11 text-left' : ''}`}
                >
                  {isHistoryItem ? (
                    <History className="w-[18px] h-[18px] text-[#8C857B] dark:text-[#AAAAAA] group-hover:text-[#212529] dark:group-hover:text-white shrink-0" />
                  ) : (
                    <Search className="w-[18px] h-[18px] text-[#8C857B] dark:text-[#AAAAAA] group-hover:text-[#212529] dark:group-hover:text-white shrink-0" />
                  )}

                  <span className="text-md font-medium text-[#212529] dark:text-[#F1F1F1] truncate leading-tight">
                    {item.query}
                  </span>
                </QueryLabel>

                {/* Right: Video Thumbnail Preview + Remove Button */}
                <div className="flex items-center gap-1 shrink-0">
                  {displayThumbnail && (
                    <div className="relative w-14 h-8 sm:w-16 sm:h-9 rounded-md overflow-hidden bg-black/20 shrink-0 border border-black/10 dark:border-white/10 shadow-xs">
                      <VideoThumbnailImage
                        src={displayThumbnail}
                        alt=""
                        loading="lazy"
                      />
                    </div>
                  )}

                  {/* Touch screens have no hover state. */}
                  {isHistoryItem && (
                    <button
                      type="button"
                      onClick={(e) => handleRemoveItem(e, item.id)}
                      aria-label={mobile ? `ลบ “${item.query}” ออกจากประวัติการค้นหา` : undefined}
                      className={`${mobile ? 'p-2.5' : 'opacity-0 group-hover:opacity-100 p-1'} rounded-full hover:bg-black/10 dark:hover:bg-white/20 text-[#8C857B] hover:text-[#212529] dark:text-[#AAAAAA] dark:hover:text-white transition cursor-pointer`}
                      title="ลบออกจากประวัติการค้นหา"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
