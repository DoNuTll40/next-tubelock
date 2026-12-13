'use client';

import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useViewMode } from '@/context/ViewModeContext';
import { mobileTransition } from '@/lib/mobileTransition';

const SettingsNavigation = createContext(null);

// Keep the pending snapshot alive when the link that started it unmounts.
// Browser gestures across routes keep their own navigation animation.
export function MobileSettingsNavigation({ children }) {
  const pathname = usePathname();
  const commit = useRef(null);
  const fromApp = useRef(false);

  useLayoutEffect(() => {
    if (pathname !== '/settings') {
      fromApp.current = true;
      commit.current?.();
    }
  }, [pathname]);

  return <SettingsNavigation.Provider value={{ commit, fromApp }}>{children}</SettingsNavigation.Provider>;
}

export function SettingsLink({ href, onNavigate, ...props }) {
  const { isMobile, overrideMode } = useViewMode();
  const { commit } = useContext(SettingsNavigation);
  const router = useRouter();
  const pathname = usePathname();
  if (!isMobile || pathname === '/settings' || !/^\/settings(?:\?|$)/.test(href)) {
    return <Link href={href} onNavigate={onNavigate} {...props} />;
  }

  const target = overrideMode === 'mobile' ? `${href}${href.includes('?') ? '&' : '?'}app=m` : href;
  return (
    <Link
      {...props}
      href={target}
      onNavigate={(event) => {
        event.preventDefault();
        onNavigate?.(event);
        mobileTransition('mobile-forward', () => router.push(target), commit);
      }}
    />
  );
}

export function useMobileSettingsNavigation(section) {
  const { commit, fromApp } = useContext(SettingsNavigation);
  const { isMobile, overrideMode } = useViewMode();
  const router = useRouter();
  const menuScroll = useRef(0);
  const previousSection = useRef(section);
  const [visibleSection, setVisibleSection] = useState(section);
  const appMode = overrideMode === 'mobile';

  // The URL can change via the app, browser Back or Forward. Hold the previous
  // view until its snapshot is captured, then swap the title and content together.
  useLayoutEffect(() => {
    if (!isMobile || visibleSection === section) return;
    let current = true;
    mobileTransition(section ? 'mobile-forward' : 'mobile-back', () => {
      if (current) setVisibleSection(section);
    });
    return () => { current = false; };
  }, [isMobile, section, visibleSection]);

  useLayoutEffect(() => {
    if (!isMobile) return;
    window.scrollTo({ top: visibleSection ? 0 : menuScroll.current, behavior: 'instant' });
    if (previousSection.current !== visibleSection) {
      const button = visibleSection ? 'back' : previousSection.current;
      document.getElementById(`mobile-setting-${button}`)?.focus({ preventScroll: true });
      previousSection.current = visibleSection;
    }
    commit.current?.();
  }, [isMobile, visibleSection, commit]);

  function openSection(id) {
    if (section || window.history.state?.settingsMenu) return;
    const url = `/settings?${id}${appMode ? '&app=m' : ''}`;
    menuScroll.current = window.scrollY;
    // These sections are local views. Next syncs useSearchParams with pushState.
    window.history.pushState({ settingsMenu: true }, '', url);
  }

  function goBack() {
    if (section !== visibleSection) return;
    if (section) {
      if (window.history.state?.settingsMenu) router.back();
      // A deep link may have no settings menu entry behind it.
      else window.history.replaceState(null, '', appMode ? '/settings?app=m' : '/settings');
      return;
    }
    mobileTransition('mobile-back', () => {
      if (fromApp.current) router.back();
      else router.replace(appMode ? '/?app=m' : '/');
    }, commit);
  }

  return { subPage: visibleSection, openSection, goBack };
}
