'use client';

import React, { Suspense } from 'react';
import { MobileSettingsNavigation } from '@/components/settings/MobileSettingsNavigation';
import Navbar from '@/components/Navbar';
import Sidebar from '@/components/Sidebar';
import SidebarDrawer from '@/components/SidebarDrawer';
import BottomNav from '@/components/BottomNav';
import { SessionProvider } from '@/context/SessionContext';
import { GlobalPlayerProvider } from '@/context/GlobalPlayerContext';
import { useViewMode } from '@/context/ViewModeContext';
import { usePathname } from 'next/navigation';

export default function AppShell({ session, children }) {
  const pathname = usePathname();
  const { isDesktop, isMobile, mounted } = useViewMode();

  // Avoid flash of wrong layout before hydration
  // On server, default to desktop layout (avoids SSR mismatch)
  const showDesktopLayout = !mounted ? true : isDesktop;
  const showMobileLayout = !mounted ? false : isMobile;
  const isExcludedPage = pathname?.startsWith('/watch') || pathname?.startsWith('/settings');

  const isLoginPage = pathname?.startsWith('/login');
  const isTubelockDoc = pathname?.startsWith('/tubelock');

  const shellContent = pathname === '/install' ? children : isLoginPage ? (
    <main className="min-h-screen w-full relative bg-[#FBF9F5] text-[#212529] dark:bg-[#0F0F0F] dark:text-[#F1F1F1]">
      {children}
    </main>
  ) : isTubelockDoc ? (
    <main className="min-h-screen w-full relative bg-[#FBF9F5] dark:bg-[#0F0F0F] text-[#212529] dark:text-[#F1F1F1]">
      {children}
    </main>
  ) : (
    <div className="flex flex-col min-h-screen w-full relative bg-[#FBF9F5] dark:bg-[#0F0F0F] text-[#212529] dark:text-[#F1F1F1] transition-colors duration-200">
      {/* Top Navigation */}
      <Suspense>
        <Navbar session={session} />
      </Suspense>

      {/* Main Body */}
      <div className="flex-1 flex w-full">
        {/* Desktop Sidebar (hidden on mobile via CSS before hydration to prevent SSR desktop flash!) */}
        {showDesktopLayout && (
          <div className={!mounted ? 'hidden md:contents' : 'contents'}>
            <Sidebar />
          </div>
        )}

        <main
          className={`flex-1 w-full min-w-0 transition-all duration-0 ${
            !mounted
              ? (!isExcludedPage ? 'pb-20 md:pb-0' : 'pb-0')
              : (showMobileLayout && !isExcludedPage ? 'pb-20' : 'pb-0')
          }`}
        >
          {children}
        </main>
      </div>

      {/* Slide-over Overlay Drawer (YouTube-style drawer for /settings, /watch, or when toggled) */}
      <SidebarDrawer />

      {/* Mobile Bottom Nav (visible on mobile via CSS from frame 0 before hydration!) */}
      {(!mounted || showMobileLayout) && (
        <div className={!mounted ? 'md:hidden' : 'contents'}>
          <BottomNav />
        </div>
      )}
    </div>
  );

  return (
    <SessionProvider session={session}>
      <GlobalPlayerProvider>
        <MobileSettingsNavigation>{shellContent}</MobileSettingsNavigation>
      </GlobalPlayerProvider>
    </SessionProvider>
  );
}
