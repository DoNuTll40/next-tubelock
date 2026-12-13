'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, Loader2, Search, X } from 'lucide-react';
import { setMobilePreviewSuppressed } from '@/lib/hoverPreviewPreference';
import SearchDropdown from './SearchDropdown';

function transitionSearch(type, update, backCommit) {
  if (
    typeof document.startViewTransition !== 'function' ||
    !CSS.supports('selector(:active-view-transition-type(mobile-search-open))') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    update();
    return;
  }

  if (backCommit?.current) return;
  try {
    const transition = document.startViewTransition({
      types: [type],
      update: () => {
        if (!backCommit) return flushSync(update);
        // router.back() returns before the previous screen is committed.
        return new Promise((resolve) => {
          // Release the snapshot if Back is cancelled or stays on this URL.
          const timeout = setTimeout(() => {
            transition.skipTransition();
            backCommit.current?.();
          }, 1800);
          backCommit.current = () => {
            clearTimeout(timeout);
            backCommit.current = null;
            resolve();
          };
          update();
        });
      },
    });
    transition.ready.catch(() => backCommit?.current?.());
  } catch {
    update();
  }
}

function BackButton({ onClick }) {
  return (
    <button
      type="button"
      aria-label="ย้อนกลับ"
      onClick={onClick}
      className="grid size-11 shrink-0 place-items-center rounded-full active:bg-black/5 dark:active:bg-white/10"
    >
      <ArrowLeft className="size-5" />
    </button>
  );
}

function ClearButton({ onClick, opensDialog }) {
  return (
    <button
      type="button"
      aria-label="ล้างข้อความค้นหา"
      aria-haspopup={opensDialog ? 'dialog' : undefined}
      onClick={onClick}
      className="grid size-10 shrink-0 place-items-center rounded-full active:bg-black/5 dark:active:bg-white/10"
    >
      <X className="size-5" />
    </button>
  );
}

export default function MobileSearch({ routeKey, mounted, initialQuery, onSelectQuery, onBack }) {
  const dialogRef = useRef(null);
  const backCommit = useRef(null);
  const contentRef = useRef(null);
  const inputRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [isPending, startNavigation] = useTransition();
  const finishBack = useCallback(() => backCommit.current?.(), []);

  useEffect(() => {
    if (!visible) return;
    setMobilePreviewSuppressed('mobile-search', true);
    return () => setMobilePreviewSuppressed('mobile-search', false);
  }, [visible]);

  // The on-screen keyboard can cover the bottom of a 100dvh dialog.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!visible || !viewport) return;
    const content = contentRef.current;
    const fitKeyboard = () => {
      content.style.maxHeight = `${viewport.height}px`;
    };
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      content.style.removeProperty('max-height');
    };
  }, [visible]);

  function openSearch(value = initialQuery) {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setQuery(value);

    // Focus during the tap so iOS can open the keyboard. Keep the dialog
    // transparent until the browser has captured the previous screen.
    dialog.showModal();
    inputRef.current.focus({ preventScroll: true });
    // Results sit above the search editor, while the feed sits below it.
    transitionSearch(onBack ? 'mobile-search-close' : 'mobile-search-open', () => {
      if (dialog.open) setVisible(true);
    });
  }

  function closeSearch() {
    dialogRef.current?.close();
    setVisible(false);
  }

  useLayoutEffect(() => {
    // The new route is already behind the opaque dialog. Capture the
    // dialog first, then slide the destination directly over it.
    if (dialogRef.current?.open) transitionSearch('mobile-search-open', closeSearch);
    return finishBack;
  }, [routeKey, finishBack]);

  function goBack() {
    transitionSearch(onBack ? 'mobile-search-open' : 'mobile-search-close', closeSearch);
  }

  function selectQuery(value, thumbnail) {
    if (!value.trim() || isPending) return;
    if (onBack && value.trim() === initialQuery) {
      // The same query won't trigger a route change.
      transitionSearch('mobile-search-open', closeSearch);
    }
    startNavigation(() => onSelectQuery(value, thumbnail));
  }

  return (
    <>
      {onBack ? (
        <div className={`${!mounted ? 'md:hidden ' : ''}-ml-2.5 flex min-w-0 flex-1 items-center gap-1`}>
          <BackButton onClick={() => transitionSearch('mobile-search-close', onBack, backCommit)} />
          <div className="flex h-10 min-w-0 flex-1 items-center rounded-full bg-[#EFECE6] dark:bg-[#222222]">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => openSearch()}
              className="h-full min-w-0 flex-1 truncate rounded-full pl-4 pr-1 text-left text-base font-medium"
            >
              {initialQuery || 'ค้นหาใน TubeLock'}
            </button>
            {initialQuery && <ClearButton opensDialog onClick={() => openSearch('')} />}
          </div>
        </div>
      ) : (
        <button
          type="button"
          aria-label="ค้นหา"
          aria-haspopup="dialog"
          onClick={() => openSearch()}
          className={`${!mounted ? 'md:hidden ' : ''}p-2 rounded-full hover:bg-[#EFECE6] dark:hover:bg-[#222222] text-[#212529] dark:text-[#F1F1F1]`}
        >
          <Search className="size-5" />
        </button>
      )}

      {mounted && (
        <dialog
          ref={dialogRef}
          aria-label="ค้นหาใน TubeLock"
          onCancel={(event) => {
            event.preventDefault();
            goBack();
          }}
          className={`mobile-search fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-[#FBF9F5] p-0 text-[#212529] backdrop:bg-transparent dark:bg-[#0F0F0F] dark:text-[#F1F1F1] ${visible ? '' : 'opacity-0'}`}
        >
          <div ref={contentRef} className="flex h-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
            <form
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                selectQuery(query);
              }}
              className="flex h-14 shrink-0 items-center gap-1 border-b border-[#EFECE6] px-1.5 dark:border-white/10"
            >
              <BackButton onClick={goBack} />
              <div className="flex h-10 min-w-0 flex-1 items-center rounded-full bg-[#EFECE6] pl-4 focus-within:ring-1 focus-within:ring-[#FF7A00] dark:bg-[#222222]">
                <input
                  ref={inputRef}
                  aria-label="ค้นหาใน TubeLock"
                  placeholder="ค้นหาใน TubeLock"
                  enterKeyHint="search"
                  autoComplete="off"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-full min-w-0 flex-1 select-text bg-transparent pr-2 text-base outline-none placeholder:text-[#777167] dark:placeholder:text-[#AAAAAA]"
                />
                {query && (
                  <ClearButton
                    onClick={() => {
                      setQuery('');
                      inputRef.current.focus();
                    }}
                  />
                )}
              </div>
              <button
                type="submit"
                aria-label="ค้นหา"
                disabled={!query.trim() || isPending}
                aria-busy={isPending}
                className="grid size-11 shrink-0 place-items-center rounded-full text-[#C55700] active:bg-black/5 disabled:text-[#8C857B] dark:text-[#FF963D] dark:active:bg-white/10 dark:disabled:text-[#888888]"
              >
                {isPending ? <Loader2 className="size-5 motion-safe:animate-spin" /> : <Search className="size-5" />}
              </button>
            </form>
            <SearchDropdown mobile isOpen={visible} searchQuery={query} onSelectQuery={selectQuery} />
          </div>
        </dialog>
      )}
    </>
  );
}
