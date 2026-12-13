'use client';

import { SettingsLink } from '@/components/settings/MobileSettingsNavigation';
import { usePathname, useSearchParams } from 'next/navigation';
import { User } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import gsap from 'gsap';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import ConfirmModal from '@/components/ui/ConfirmModal';
import {
  AccountUserIcon,
  ChannelAtIcon,
  DisplaySlidersIcon,
  LogoutDoorIcon,
  PlayerPlayIcon,
  PrivacyShieldIcon,
} from '@/components/icons/ProfileMenuIcons';
import { getChannelHref } from '@/lib/channelHandle';

const settingsLinks = [
  { tab: 'account', label: 'บัญชีและความปลอดภัย', icon: AccountUserIcon },
  { tab: 'general', label: 'การแสดงผลและธีม', icon: DisplaySlidersIcon },
  { tab: 'player', label: 'การเล่นและตัวเล่น', icon: PlayerPlayIcon },
  { tab: 'system', label: 'ความเป็นส่วนตัว', icon: PrivacyShieldIcon },
];

const avatarControl =
  'grid size-10 shrink-0 place-items-center rounded-full border border-transparent p-0.5 transition-colors hover:border-[#FF7A00]/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C55700] motion-reduce:transition-none dark:focus-visible:outline-[#FF963D]';
const menuAction =
  'group flex min-h-10 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#C55700] motion-reduce:transition-none dark:focus-visible:outline-[#FF963D]';
const menuLinkIdle =
  `${menuAction} text-[#3A352F] hover:bg-[#F5F2EB] hover:text-[#1B1714] dark:text-[#E6E2DE] dark:hover:bg-white/[0.07] dark:hover:text-white`;
const menuLinkActive =
  `${menuAction} bg-[#FFE9D3] text-[#873D00] font-semibold ring-1 ring-inset ring-[#D87D2B]/30 dark:bg-[#402911] dark:text-[#FFC28B] dark:ring-[#FF963D]/30`;
const menuIconIdle =
  'text-[#70675E] group-hover:text-[#C55700] group-focus-visible:text-[#C55700] dark:text-[#A8A29C] dark:group-hover:text-[#FF963D] dark:group-focus-visible:text-[#FF963D]';
const menuIconActive = 'text-[#C55700] dark:text-[#FF963D]';

async function gravatarUrl() {
  const email = localStorage.getItem('pt_gravatar_email')?.trim().toLowerCase();
  const fallback = localStorage.getItem('pt_fallback_avatar') || 'mp';
  const hash =
    email && globalThis.crypto?.subtle
      ? await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
      : null;
  const avatarId = hash
    ? Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
    : '';
  return `https://www.gravatar.com/avatar/${avatarId}?d=${encodeURIComponent(fallback)}&s=96`;
}

function ProfileAvatar({ src, onError }) {
  return (
    <span className="grid size-full place-items-center overflow-hidden rounded-full bg-[#EFECE6] ring-1 ring-inset ring-black/5 dark:bg-white/10 dark:ring-white/10">
      {src ? (
        <BrowserMediaImage src={src} alt="" onError={onError} className="size-full object-cover" />
      ) : (
        <User aria-hidden="true" className="size-1/2 text-[#70675E] dark:text-[#AAAAAA]" />
      )}
    </span>
  );
}

export default function ProfileDropdown({ session }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [gravatar, setGravatar] = useState('');
  const [failedImage, setFailedImage] = useState('');
  const wrapperRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const logoutFormRef = useRef(null);
  const panelId = useId();
  const profilePicture = session?.picture;

  useEffect(() => {
    if (profilePicture) return;

    let active = true;
    async function updateAvatar() {
      const url = await gravatarUrl().catch(() => '');
      if (active) setGravatar(url);
    }

    void updateAvatar();
    window.addEventListener('storage', updateAvatar);
    return () => {
      active = false;
      window.removeEventListener('storage', updateAvatar);
    };
  }, [profilePicture]);

  useEffect(() => {
    if (!open) return;

    function dismissOutside(event) {
      if (!wrapperRef.current?.contains(event.target)) setOpen(false);
    }

    function dismissWithEscape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }

    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissWithEscape, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissWithEscape, true);
    };
  }, [open]);

  // Crisp GSAP entrance for dropdown panel & staggered menu rows
  useEffect(() => {
    if (!open || !panelRef.current) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const panel = panelRef.current;
    const rows = panel.querySelectorAll('[data-menu-row]');
    const tl = gsap.timeline();
    tl.fromTo(
      panel,
      { opacity: 0, y: -6, scale: 0.97 },
      { opacity: 1, y: 0, scale: 1, duration: 0.18, ease: 'power3.out', clearProps: 'transform' },
      0
    );
    if (rows.length > 0) {
      tl.fromTo(
        rows,
        { opacity: 0, x: -4 },
        { opacity: 1, x: 0, duration: 0.16, stagger: 0.022, ease: 'power2.out', clearProps: 'transform' },
        0.04
      );
    }
    return () => tl.kill();
  }, [open]);

  const avatarSrc = profilePicture || gravatar;
  const avatar = {
    src: avatarSrc !== failedImage ? avatarSrc : undefined,
    onError: () => setFailedImage(avatarSrc),
  };

  const channelHref = getChannelHref(session?.handle) || '/settings?channel';
  const isChannelActive = Boolean(
    (session?.handle && pathname === getChannelHref(session.handle)) ||
      (pathname === '/settings' && searchParams?.has('channel'))
  );

  if (!session) {
    return (
      <SettingsLink href="/settings" aria-label="ตั้งค่าระบบ" className={avatarControl}>
        <ProfileAvatar {...avatar} />
      </SettingsLink>
    );
  }

  return (
    <div
      ref={wrapperRef}
      className="relative shrink-0"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label="เมนูโปรไฟล์"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen((value) => !value);
        }}
        className={`${avatarControl} cursor-pointer aria-expanded:border-[#FF7A00]`}
      >
        <ProfileAvatar {...avatar} />
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-4rem)] origin-top-right overflow-y-auto overscroll-contain rounded-2xl border border-[#E6E0D7] bg-[#FFFDFA] shadow-[0_16px_40px_-16px_#17110E55] dark:border-white/10 dark:bg-[#191818] dark:shadow-[0_16px_44px_-12px_#000A]"
        >
          <div className="flex items-center gap-3 border-b border-[#EFECE6] px-4 py-3.5 dark:border-white/10">
            <div className="size-11 shrink-0">
              <ProfileAvatar {...avatar} />
            </div>
            <div className="min-w-0 select-text leading-snug [overflow-wrap:anywhere]">
              <p className="text-sm font-semibold text-[#211C17] dark:text-[#F7F3EF]">
                {session.name || 'บัญชี TubeLock'}
              </p>
              {session.email && (
                <p className="mt-0.5 text-xs text-[#70675E] dark:text-[#ADA6A0]">{session.email}</p>
              )}
            </div>
          </div>

          <nav aria-label="โปรไฟล์และการตั้งค่า" className="p-1.5 space-y-0.5">
            <SettingsLink
              href={channelHref}
              prefetch={false}
              data-menu-row=""
              aria-current={isChannelActive ? 'page' : undefined}
              onNavigate={() => setOpen(false)}
              className={isChannelActive ? menuLinkActive : menuLinkIdle}
            >
              <ChannelAtIcon
                active={isChannelActive}
                className={isChannelActive ? menuIconActive : menuIconIdle}
              />
              <span>ช่องของฉัน</span>
            </SettingsLink>

            {settingsLinks.map(({ tab, label, icon: Icon }) => {
              const isActive = pathname === '/settings' && searchParams?.has(tab);
              return (
                <SettingsLink
                  key={tab}
                  href={`/settings?${tab}`}
                  prefetch={false}
                  data-menu-row=""
                  aria-current={isActive ? 'page' : undefined}
                  onNavigate={() => setOpen(false)}
                  className={isActive ? menuLinkActive : menuLinkIdle}
                >
                  <Icon active={isActive} className={isActive ? menuIconActive : menuIconIdle} />
                  <span>{label}</span>
                </SettingsLink>
              );
            })}
          </nav>

          <div className="border-t border-[#EFECE6] p-1.5 dark:border-white/10">
            <button
              type="button"
              data-menu-row=""
              onClick={() => {
                setOpen(false);
                setShowLogoutModal(true);
              }}
              className={`${menuAction} cursor-pointer text-[#AB2D35] hover:bg-[#FFF0F0] dark:text-[#FFA3A7] dark:hover:bg-[#FF6C75]/10`}
            >
              <LogoutDoorIcon className="text-[#AB2D35] dark:text-[#FFA3A7]" />
              <span>ออกจากระบบ</span>
            </button>
          </div>
        </div>
      )}

      <form ref={logoutFormRef} action="/api/auth/logout" method="get" className="hidden">
        <input type="hidden" name="from" value="/login" />
      </form>

      <ConfirmModal
        isOpen={showLogoutModal}
        onClose={() => {
          if (!isLoggingOut) setShowLogoutModal(false);
        }}
        onConfirm={() => {
          setIsLoggingOut(true);
          logoutFormRef.current?.submit();
        }}
        title="ออกจากระบบ?"
        subtitle={session.email || session.name || 'บัญชี TubeLock'}
        description="คุณจะต้องเข้าสู่ระบบใหม่อีกครั้งเพื่ออัปโหลด แก้ไขวิดีโอ และจัดการเพลย์ลิสต์ส่วนตัว"
        confirmLabel="ออกจากระบบ"
        busyLabel="กำลังออกจากระบบ..."
        isBusy={isLoggingOut}
      />
    </div>
  );
}
