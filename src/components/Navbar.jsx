'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Menu, Search, Mic, Plus, Bell, X } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { useSidebar } from '@/context/SidebarContext';
import { useViewMode } from '@/context/ViewModeContext';
import { RESTRICTED_POSTER } from '@/lib/videoUtils';
import MobileSearch from './navbar/MobileSearch';
import ProfileDropdown from './navbar/ProfileDropdown';
import SearchDropdown from './navbar/SearchDropdown';

export default function Navbar({ session }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const isResultsPage = pathname === '/results';
  const urlQuery = isResultsPage ? searchParams.get('search_query') : null;
  const { toggleSidebar, toggleDrawer } = useSidebar();
  const { isDesktop, mounted } = useViewMode();
  const [searchQuery, setSearchQuery] = useState(urlQuery || '');
  const [previousUrlQuery, setPreviousUrlQuery] = useState(urlQuery);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchContainerRef = useRef(null);
  const searchInputRef = useRef(null);

  if (urlQuery !== previousUrlQuery) {
    setPreviousUrlQuery(urlQuery);
    if (urlQuery) setSearchQuery(urlQuery);
  }

  const sanitizeHistoryThumb = (thumb) =>
    typeof thumb === 'string' && thumb.trim() && thumb.trim() !== RESTRICTED_POSTER
      ? thumb.trim()
      : null;

  const handleSelectQuery = (query, thumbnail) => {
    setSearchQuery(query);
    setIsSearchFocused(false);
    if (query.trim()) {
      let effectiveThumb = sanitizeHistoryThumb(thumbnail);
      try {
        const saved = localStorage.getItem('tubelock_search_history');
        const parsed = saved ? JSON.parse(saved) : [];
        const existing = parsed.find((item) => item.query.toLowerCase() === query.trim().toLowerCase());
        effectiveThumb ||= sanitizeHistoryThumb(existing?.thumbnail);
        const filtered = parsed.filter((item) => item.query.toLowerCase() !== query.trim().toLowerCase());
        const updated = [{ id: 'h_' + Date.now(), query: query.trim(), thumbnail: effectiveThumb }, ...filtered].slice(0, 25);
        localStorage.setItem('tubelock_search_history', JSON.stringify(updated));
      } catch (_) { }

      // A repeated mobile search reveals the results already under the dialog.
      if (isDesktop || query.trim() !== urlQuery) {
        const formattedQuery = encodeURIComponent(query.trim()).replace(/%20/g, '+');
        router.push(`/results?search_query=${formattedQuery}`);
      }

      // Save to account database if logged in
      fetch('/api/search/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: query.trim(), thumbnail: effectiveThumb }),
      }).catch(() => {});
    }
  };

  const handleSearch = (e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      setIsSearchFocused(false);
      let foundThumb = null;
      try {
        const saved = localStorage.getItem('tubelock_search_history');
        const parsed = saved ? JSON.parse(saved) : [];
        const existing = parsed.find((item) => item.query.toLowerCase() === searchQuery.trim().toLowerCase());
        foundThumb = sanitizeHistoryThumb(existing?.thumbnail);
        const filtered = parsed.filter((item) => item.query.toLowerCase() !== searchQuery.trim().toLowerCase());
        const updated = [{ id: 'h_' + Date.now(), query: searchQuery.trim(), thumbnail: foundThumb }, ...filtered].slice(0, 25);
        localStorage.setItem('tubelock_search_history', JSON.stringify(updated));
      } catch (_) { }

      const formattedQuery = encodeURIComponent(searchQuery.trim()).replace(/%20/g, '+');
      router.push(`/results?search_query=${formattedQuery}`);

      // Save to account database if logged in
      fetch('/api/search/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: searchQuery.trim(), thumbnail: foundThumb }),
      }).catch(() => {});
    }
  };

  const isWatchPage = pathname?.startsWith('/watch');
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    if (!isWatchPage) return;

    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isWatchPage]);

  // On mobile: hide navbar on /watch and /settings
  if ((pathname?.startsWith('/watch') || pathname?.startsWith('/settings')) && !isDesktop) {
    return null;
  }

  // โปร่งแสงบนหน้า /watch เมื่ออยู่ที่ด้านบนสุด เพื่อให้แสง Ambient ลอยทะลุผ่านเหมือน YouTube
  const isTransparent = isWatchPage && !isScrolled;
  // ก่อน hydrate/วัดความกว้างจอ isDesktop จะเป็น true เสมอ ทำให้ Navbar แบบ desktop (ช่องค้นหา + ไมค์)
  // โผล่แวบบนมือถือในหน้า /watch และ /settings -> ซ่อนด้วย CSS บนจอเล็กจนกว่าจะ mounted
  const hideOnMobileUntilMounted =
    !mounted && (pathname?.startsWith('/watch') || pathname?.startsWith('/settings'));

  function leaveResults() {
    const canGoBack = window.navigation?.canGoBack ?? window.history.length > 1;
    if (canGoBack) router.back();
    else router.replace('/');
  }

  const showMobileSearch = !mounted || !isDesktop;
  const mobileResults = isResultsPage && showMobileSearch;
  const logoDisplay = mobileResults ? (mounted ? 'hidden' : 'hidden md:flex') : 'flex';
  const actionWidth = mobileResults ? (mounted ? 'min-w-0 flex-1' : 'max-md:min-w-0 max-md:flex-1 md:shrink-0') : 'shrink-0';

  return (
    <header
      className={`${hideOnMobileUntilMounted ? 'max-md:hidden ' : ''}sticky top-0 z-40 w-full px-4 py-2 select-none h-14 flex items-center transition-colors duration-300 ${isTransparent
        ? 'bg-transparent border-b border-transparent backdrop-blur-none'
        : 'bg-[#FBF9F5]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#EFECE6] dark:border-white/10'
        }`}
    >
      <div className="w-full flex items-center justify-between gap-2 sm:gap-3 lg:gap-4">
        {/* The query replaces the logo on mobile results. */}
        <div className={`${logoDisplay} items-center gap-2 lg:gap-3 shrink-0 z-10`}>
          <button
            type="button"
            onClick={() => {
              const usesOverlayDrawer =
                pathname?.startsWith('/settings') ||
                pathname?.startsWith('/watch') ||
                pathname === '/upload' ||
                /^\/videos\/[^/]+\/edit/.test(pathname || '') ||
                !isDesktop;

              if (usesOverlayDrawer) {
                toggleDrawer();
              } else {
                toggleSidebar();
              }
            }}
            className="hidden md:block p-2 rounded-full hover:bg-[#EFECE6] dark:hover:bg-[#222222] active:scale-95 transition text-[#212529] dark:text-[#F1F1F1] cursor-pointer"
            title="เมนูนำทาง"
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link href="/" className="flex items-center gap-2 transition">
            <Image
              src="/images/TubeLock.png"
              alt="TubeLock Logo"
              width={28}
              height={28}
              loading="eager"
              className="w-7 h-7 rounded-lg object-contain shadow-[0_2px_8px_rgba(255,122,0,0.3)] shrink-0"
            />
            <div className="flex items-start gap-1">
              <span className="font-bold text-base tracking-tight text-[#212529] dark:text-[#F1F1F1]">
                Tube<span className="text-[#FF7A00]">Lock</span>
              </span>
              <span className="text-[9px] font-semibold text-[#8C857B] dark:text-[#888888] -mt-0.5">TH</span>
            </div>
          </Link>
        </div>

        {/* Center: Search Bar (hidden on mobile via CSS before hydration to prevent SSR desktop flash!) */}
        {isDesktop && (
          <div className={`${!mounted ? 'hidden md:flex' : 'flex'} flex-1 min-w-0 max-w-[440px] lg:max-w-[520px] mx-auto xl:mx-0 xl:absolute xl:left-1/2 xl:-translate-x-1/2 xl:w-full xl:max-w-[560px] 2xl:max-w-[640px] xl:px-4 items-center justify-center z-20 xl:pointer-events-none`}>
            <div ref={searchContainerRef} className="relative flex items-center justify-center w-full xl:pointer-events-auto">
              <div className="relative flex-1 min-w-0">
                <form onSubmit={handleSearch} className="flex items-center w-full h-9 lg:h-10">
                  <div
                    className={`h-9 lg:h-10 flex items-center flex-1 min-w-0 relative rounded-l-full border bg-white dark:bg-[#121212] overflow-hidden shadow-2xs transition-all duration-200 ${
                      isSearchFocused
                        ? 'border-[#FF7A00] pl-3.5 z-10 shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)]'
                        : 'border-[#EFECE6] dark:border-white/15 pl-3.5 lg:pl-4'
                    }`}
                  >
                    {/* Search Icon inside input when focused (YouTube Style) */}
                    {isSearchFocused && (
                      <Search className="w-4 h-4 text-[#8C857B] dark:text-[#AAAAAA] mr-2 shrink-0 animate-in fade-in duration-150" />
                    )}

                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onFocus={() => setIsSearchFocused(true)}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setIsSearchFocused(false);
                          searchInputRef.current?.blur();
                        }
                      }}
                      placeholder="ค้นหาใน TubeLock"
                      className="w-full min-w-0 h-full pr-2 text-sm lg:text-md text-[#212529] dark:text-[#F1F1F1] placeholder:text-[#8C857B] dark:placeholder:text-[#777777] focus:outline-none bg-transparent"
                    />

                    {/* Clear "X" button when input has text */}
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          searchInputRef.current?.focus();
                        }}
                        className="p-1 mr-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/15 text-[#8C857B] hover:text-[#212529] dark:text-[#AAAAAA] dark:hover:text-white transition cursor-pointer shrink-0"
                        title="ล้างข้อความค้นหา"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="h-9 lg:h-10 px-4 lg:px-6 rounded-r-full bg-[#F5F2EB] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2a2a2a] border-y border-r border-[#EFECE6] dark:border-white/15 -ml-[1px] text-[#212529] dark:text-[#F1F1F1] flex items-center justify-center cursor-pointer transition active:bg-[#E5E0D8] shrink-0"
                    title="ค้นหา"
                  >
                    <Search className="w-4 h-4 lg:w-4.5 lg:h-4.5" />
                  </button>
                </form>

                {/* 🔍 YouTube-style Search History & Autocomplete Dropdown */}
                <SearchDropdown
                  isOpen={isSearchFocused}
                  searchQuery={searchQuery}
                  onSelectQuery={handleSelectQuery}
                  onClose={() => setIsSearchFocused(false)}
                  searchContainerRef={searchContainerRef}
                />
              </div>

              {/* Voice Search Button (lg+ to avoid crowding tablet/split-screen header) */}
              <button
                type="button"
                className="hidden lg:flex ml-2.5 xl:ml-3 w-10 h-10 rounded-full bg-[#F5F2EB] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2a2a2a] items-center justify-center text-[#212529] dark:text-[#F1F1F1] transition cursor-pointer shrink-0"
                title="ค้นหาด้วยเสียง"
              >
                <Mic className="w-4.5 h-4.5" />
              </button>
            </div>
          </div>
        )}

        {/* Right: Actions and profile */}
        <div className={`flex items-center gap-1.5 lg:gap-2 ml-auto z-10 ${actionWidth}`}>
          {/* Keep the dialog mounted over the previous page until the new route commits. */}
          {showMobileSearch && (
            <MobileSearch
              routeKey={`${pathname}?${searchParams}`}
              mounted={mounted}
              initialQuery={urlQuery || ''}
              onSelectQuery={handleSelectQuery}
              onBack={isResultsPage ? leaveResults : undefined}
            />
          )}

          {/* Create / Upload button (Desktop: icon-only on md, icon+label on lg+) */}
          {isDesktop && (
            <Link
              href="/upload"
              className={`${!mounted ? 'hidden md:flex' : 'flex'} items-center justify-center gap-1.5 h-9 px-2.5 lg:px-3.5 rounded-full bg-[#F5F2EB] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2a2a2a] text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] transition active:scale-95 shrink-0`}
              title="อัปโหลดวิดีโอ"
            >
              <Plus className="w-4 h-4 text-[#FF7A00] shrink-0" />
              <span className="hidden lg:inline">สร้าง</span>
            </Link>
          )}

          {/* Notifications Bell */}
          {isDesktop && (
            <button
              type="button"
              className={`${!mounted ? 'hidden md:flex' : 'flex'} p-2 rounded-full hover:bg-[#EFECE6] dark:hover:bg-[#222222] text-[#212529] dark:text-[#F1F1F1] transition shrink-0`}
              title="การแจ้งเตือน"
            >
              <Bell className="w-5 h-5" />
            </button>
          )}

          <ProfileDropdown session={session} />
        </div>
      </div>
    </header>
  );
}
