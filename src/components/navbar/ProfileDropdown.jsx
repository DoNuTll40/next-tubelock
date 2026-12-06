'use client';

import Link from 'next/link';
import { AtSign, LogOut, PlayCircle, ShieldCheck, Sliders, User } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import { getChannelHref } from '@/lib/channelHandle';

const settingsLinks = [
  { tab: 'account', label: 'บัญชีและความปลอดภัย', icon: User },
  { tab: 'general', label: 'การแสดงผลและธีม', icon: Sliders },
  { tab: 'player', label: 'การเล่นและตัวเล่น', icon: PlayCircle },
  { tab: 'system', label: 'ความเป็นส่วนตัว', icon: ShieldCheck },
];

const avatarControl = 'grid size-10 shrink-0 place-items-center rounded-full border border-transparent p-0.5 transition-colors hover:border-[#FF7A00]/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C55700] motion-reduce:transition-none dark:focus-visible:outline-[#FF963D]';
const menuAction = 'flex min-h-10 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#C55700] motion-reduce:transition-none dark:focus-visible:outline-[#FF963D]';
const menuLink = `${menuAction} text-[#3A352F] hover:bg-[#F5F2EB] dark:text-[#E6E2DE] dark:hover:bg-white/8`;
const menuIcon = 'size-4 shrink-0 text-[#70675E] dark:text-[#A8A29C]';

async function gravatarUrl() {
  const email = localStorage.getItem('pt_gravatar_email')?.trim().toLowerCase();
  const fallback = localStorage.getItem('pt_fallback_avatar') || 'mp';
  const hash = email && globalThis.crypto?.subtle
    ? await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
    : null;
  const avatarId = hash ? Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('') : '';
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
  const [open, setOpen] = useState(false);
  const [gravatar, setGravatar] = useState('');
  const [failedImage, setFailedImage] = useState('');
  const wrapperRef = useRef(null);
  const triggerRef = useRef(null);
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

  const avatarSrc = profilePicture || gravatar;
  const avatar = {
    src: avatarSrc !== failedImage ? avatarSrc : undefined,
    onError: () => setFailedImage(avatarSrc),
  };

  if (!session) {
    return (
      <Link href="/settings" aria-label="ตั้งค่าระบบ" className={avatarControl}>
        <ProfileAvatar {...avatar} />
      </Link>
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
          id={panelId}
          className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-4rem)] origin-top-right overflow-y-auto overscroll-contain rounded-2xl border border-[#E6E0D7] bg-[#FFFDFA] shadow-[0_16px_40px_-16px_#17110E55] dark:border-white/10 dark:bg-[#191818] dark:shadow-[0_16px_44px_-12px_#000A] motion-safe:animate-[fadeIn_150ms_ease-out]"
        >
          <div className="flex items-center gap-3 border-b border-[#EFECE6] px-4 py-3.5 dark:border-white/10">
            <div className="size-11 shrink-0">
              <ProfileAvatar {...avatar} />
            </div>
            <div className="min-w-0 select-text leading-snug [overflow-wrap:anywhere]">
              <p className="text-sm font-semibold text-[#211C17] dark:text-[#F7F3EF]">{session.name || 'บัญชี TubeLock'}</p>
              {session.email && <p className="mt-0.5 text-xs text-[#70675E] dark:text-[#ADA6A0]">{session.email}</p>}
            </div>
          </div>

          <nav aria-label="โปรไฟล์และการตั้งค่า" className="p-1.5">
            <Link href={getChannelHref(session.handle) || '/settings?channel'} prefetch={false} onNavigate={() => setOpen(false)} className={menuLink}>
              <AtSign aria-hidden="true" className={menuIcon} />
              ช่องของฉัน
            </Link>
            {settingsLinks.map(({ tab, label, icon: Icon }) => (
              <Link key={tab} href={`/settings?${tab}`} prefetch={false} onNavigate={() => setOpen(false)} className={menuLink}>
                <Icon aria-hidden="true" className={menuIcon} />
                {label}
              </Link>
            ))}
          </nav>

          <form
            action="/api/auth/logout"
            method="get"
            onSubmit={(event) => {
              if (!window.confirm('ต้องการออกจากระบบหรือไม่?')) event.preventDefault();
            }}
            className="border-t border-[#EFECE6] p-1.5 dark:border-white/10"
          >
            <input type="hidden" name="from" value="/login" />
            <button
              type="submit"
              className={`${menuAction} cursor-pointer text-[#AB2D35] hover:bg-[#FFF0F0] dark:text-[#FFA3A7] dark:hover:bg-[#FF6C75]/10`}
            >
              <LogOut aria-hidden="true" className="size-4 shrink-0" />
              ออกจากระบบ
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
