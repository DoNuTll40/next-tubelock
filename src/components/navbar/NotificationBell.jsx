'use client';

import Link from 'next/link';
import {
  Bell, BellRing, Captions, Check, CheckCheck, ChevronRight, CircleAlert, CircleCheck,
  Clapperboard, Heart, ListVideo, LoaderCircle, Megaphone, MessageCircle, Reply, UserPlus, X, Settings, ArrowLeft,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import { formatThaiRelativeTime } from '@/lib/formatThaiMeta';
import { useMaturePreference } from '@/lib/usePosterPreference';
import { RESTRICTED_POSTER } from '@/lib/videoUtils';
import { localDestination } from './notificationInbox';
import useNotifications from './useNotifications';
import PushSettings from './PushSettings';

const focus = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#C55700] dark:focus-visible:outline-[#FF963D]';
const accent = 'text-[#A94A00] dark:text-[#FF963D]';
const muted = 'text-[#70675E] dark:text-[#B6AEA8]';
const hover = 'hover:bg-black/5 dark:hover:bg-white/[0.07]';
const kinds = {
  new_video: [Clapperboard, 'เผยแพร่วิดีโอใหม่'],
  new_follower: [UserPlus, 'เริ่มติดตามช่องของคุณ'],
  like: [Heart, 'ชอบวิดีโอของคุณ'],
  comment: [MessageCircle, 'แสดงความคิดเห็นในวิดีโอของคุณ'],
  reply: [Reply, 'ตอบกลับความคิดเห็นของคุณ'],
  transcode_ready: [CircleCheck, 'แปลงวิดีโอเสร็จแล้ว'],
  transcode_failed: [CircleAlert, 'แปลงวิดีโอไม่สำเร็จ', 'ตรวจสอบและซ่อม'],
  subtitle_ready: [Captions, 'สร้างคำบรรยายเสร็จแล้ว'],
  subtitle_failed: [CircleAlert, 'สร้างคำบรรยายไม่สำเร็จ', 'จัดการคำบรรยาย'],
  announcement: [Megaphone, 'ประกาศจาก TubeLock'],
};

function NotificationItem({ item, markRead, close }) {
  const [brokenAvatar, setBrokenAvatar] = useState(null);
  const [Icon, label, action] = kinds[item.kind] || [Bell, 'การแจ้งเตือน'];
  const href = localDestination(item.href);
  const isUnread = !item.readAt;
  const mark = () => { if (isUnread) markRead({ id: item.id }); };
  const title = action && item.message ? item.message : label;
  const detail = item.kind === 'announcement' ? item.message : item.videoTitle;
  const avatar = item.actorAvatar !== brokenAvatar && item.actorAvatar;
  const thumb = item.thumbnailUrl !== RESTRICTED_POSTER && item.thumbnailUrl;
  const iconColor = action ? 'bg-red-500/10 text-red-700 dark:text-red-400' :
    item.kind.endsWith('_ready') ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' :
      `bg-[#FF7A00]/10 ${accent}`;
  const body = (
    <>
      <span className={`relative grid size-10 shrink-0 place-items-center rounded-full ${iconColor}`}>
        {avatar ? (
          <>
            <BrowserMediaImage
              alt="" src={avatar} referrerPolicy="no-referrer" loading="lazy"
              className="size-full rounded-full object-cover"
              onError={() => setBrokenAvatar(avatar)}
            />
            <span className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full bg-[#FFFDFA] shadow-sm dark:bg-[#302920]">
              <Icon className="size-3" aria-hidden="true" />
            </span>
          </>
        ) : <Icon className="size-5" aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        {isUnread && <span className="sr-only">ยังไม่ได้อ่าน </span>}
        <span className="block text-sm leading-5">
          {item.actorName && <strong className="font-semibold">{item.actorName} </strong>}
          {title}
        </span>
        {detail && <span className={`mt-0.5 text-[13px] leading-5 ${muted} ${item.kind === 'announcement' ? 'block whitespace-pre-wrap' : 'line-clamp-2'}`}>{detail}</span>}
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString('th-TH')} className={isUnread ? accent : muted}>
            {formatThaiRelativeTime(item.createdAt)}
          </time>
          {action && href && <span className={`inline-flex items-center gap-0.5 font-semibold ${accent}`}>{action}<ChevronRight className="size-3" aria-hidden="true" /></span>}
        </span>
      </span>
      {thumb && (
        <BrowserMediaImage
          key={thumb} alt="" src={thumb} referrerPolicy="no-referrer" loading="lazy"
          className="hidden aspect-video w-[76px] shrink-0 rounded-lg object-cover min-[410px]:block"
          onError={(event) => { event.currentTarget.style.display = 'none'; }}
        />
      )}
    </>
  );
  const bodyClass = `relative flex min-w-0 flex-1 items-start gap-3 rounded-xl py-3 pl-3 text-left ${isUnread ? 'pr-1' : 'pr-3'} ${focus}`;

  return (
    <li className={`flex items-center rounded-xl ${hover} ${isUnread ? 'bg-[#FF7A00]/[0.07]' : ''}`}>
      {href ? (
        <Link href={href} className={bodyClass} prefetch={false} onClick={mark} onNavigate={close}>
          {body}
        </Link>
      ) : (
        <div tabIndex={-1} className={bodyClass}>{body}</div>
      )}
      {isUnread && (
        <button
          type="button" title="ทำเครื่องหมายว่าอ่านแล้ว"
          onClick={(event) => {
            // Keep keyboard focus on this row when its unread control disappears.
            if (!event.detail) event.currentTarget.previousElementSibling?.focus({ preventScroll: true });
            mark();
          }}
          aria-label={`ทำเครื่องหมายว่าอ่านแล้ว ${item.actorName || ''} ${title} ${detail?.slice(0, 65) || ''}`}
          className={`group grid size-9 shrink-0 cursor-pointer place-items-center rounded-full ${accent} ${focus} ${hover}`}
        >
          <span className="size-2 rounded-full bg-[#FF7A00] group-hover:hidden group-focus-visible:hidden" />
          <Check aria-hidden="true" className="hidden size-4 group-hover:block group-focus-visible:block" />
        </button>
      )}
    </li>
  );
}

export default function NotificationBell() {
  // Discard titles and thumbnails immediately when a visibility unlock ends.
  const { mode } = useMaturePreference();
  return <InboxButton key={mode} />;
}

function InboxButton() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('inbox') !== '1') return;
    url.searchParams.delete('inbox');
    const frame = requestAnimationFrame(() => {
      history.replaceState(history.state, '', url);
      setOpen(true);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const { page, unreadCount, expired, error, loadingMore, load, markRead } = useNotifications(open);
  const wrapper = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();
  const newestId = page?.notifications[0]?.id;

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open || expired) return;
    function outside(event) {
      if (!wrapper.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, expired]);

  if (expired) return null;
  const BellIcon = open ? BellRing : Bell;

  return (
    <div
      ref={wrapper} className="relative shrink-0"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button" ref={trigger} aria-controls={open ? panelId : undefined} aria-expanded={open}
        aria-label={unreadCount ? `การแจ้งเตือน ยังไม่ได้อ่าน ${unreadCount} รายการ` : 'การแจ้งเตือน'}
        title="การแจ้งเตือน"
        onClick={(event) => { event.currentTarget.focus(); setSettings(false); setOpen((current) => !current); }}
        className={`relative grid size-10 cursor-pointer place-items-center rounded-full transition-colors ${focus} ${hover} ${open ? `bg-[#FF7A00]/10 ${accent}` : 'text-[#212529] dark:text-[#F1F1F1]'}`}
      >
        <BellIcon className="size-5" aria-hidden="true" />
        {unreadCount > 0 && (
          <span key={unreadCount} aria-hidden="true" className="absolute -top-0.5 -right-1 min-w-[18px] rounded-full bg-[#D62C30] px-1 text-[10px] leading-[18px] font-bold text-white ring-2 ring-[#FBF9F5] motion-safe:animate-[fadeIn_160ms_ease-out] dark:ring-[#0F0F0F]">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
      {open && (
        <section
          id={panelId} aria-label="การแจ้งเตือน"
          className="fixed inset-x-2 top-14 z-30 flex max-h-[min(36rem,calc(100dvh-8.5rem))] origin-top-right flex-col overflow-hidden rounded-2xl border border-[#E6E0D7] bg-[#FFFDFA] text-[#211C17] shadow-[0_16px_40px_-16px_#17110E55] motion-safe:animate-[fadeIn_150ms_ease-out] sm:absolute sm:inset-x-auto sm:top-full sm:-right-4 sm:mt-2 sm:max-h-[min(36rem,calc(100dvh-5rem))] sm:w-[26rem] dark:border-white/10 dark:bg-[#191818] dark:text-[#F7F3EF] dark:shadow-[0_16px_44px_-12px_#000A]"
        >
          <div className="flex items-center gap-1 border-b border-black/10 py-2 pr-2 pl-4 dark:border-white/10">
            <h2 className="mr-auto text-sm font-bold">{settings ? 'ตั้งค่า Push' : 'การแจ้งเตือน'}</h2>
            {!settings && <button
              type="button" disabled={!newestId || !unreadCount}
              onClick={() => markRead({ all: true, throughId: newestId })}
              className={`flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs font-semibold disabled:cursor-default disabled:opacity-50 ${accent} ${hover} ${focus}`}
            >
              <CheckCheck className="size-4" aria-hidden="true" /> อ่านทั้งหมด
            </button>}
            <button type="button" aria-label={settings ? 'กลับไปที่การแจ้งเตือน' : 'ตั้งค่าการแจ้งเตือน Push'}
              title={settings ? 'กลับ' : 'ตั้งค่า Push'} onClick={() => setSettings(!settings)}
              className={`grid size-9 shrink-0 cursor-pointer place-items-center rounded-full ${hover} ${focus}`}>
              {settings ? <ArrowLeft size={17} /> : <Settings size={17} />}
            </button>
            <button type="button" aria-label="ปิดการแจ้งเตือน" onClick={close} className={`grid size-9 cursor-pointer place-items-center rounded-full ${focus} ${hover}`}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          {settings ? <PushSettings /> : <>
          {error && (
            <div role="alert" className="flex items-center justify-center gap-2 bg-red-500/10 px-2 py-2 text-xs text-red-700 dark:text-red-300">
              {error}
              <button type="button" className={`cursor-pointer rounded-lg p-1 font-semibold underline ${focus}`} onClick={() => load()}>โหลดอีกครั้ง</button>
            </div>
          )}
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {!page && !error && (
              <div role="status" className={`flex items-center justify-center gap-2 py-12 text-sm ${muted}`}>
                <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" /> กำลังโหลดการแจ้งเตือน
              </div>
            )}
            {page?.notifications.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-5 py-9 text-center">
                <span className={`mb-1 grid size-12 place-items-center rounded-full bg-[#FF7A00]/10 ${accent}`}><Bell className="size-6" aria-hidden="true" /></span>
                <p className="text-sm font-semibold">ยังไม่มีการแจ้งเตือน</p>
                <p className={`text-xs ${muted}`}>เมื่อช่องที่คุณติดตามลงวิดีโอใหม่ จะแจ้งให้ทราบที่นี่</p>
              </div>
            )}
            {page?.notifications.length > 0 && (
              <ul className="space-y-1 p-1.5">
                {page.notifications.map((item) => (
                  <NotificationItem key={item.id} item={item} markRead={markRead} close={close} />
                ))}
              </ul>
            )}
            {page?.nextCursor && (
              <button type="button" disabled={loadingMore} onClick={() => load(page.nextCursor)} className={`w-full cursor-pointer p-3 text-sm font-semibold ${accent} ${focus} ${hover}`}>
                {loadingMore ? 'กำลังโหลด…' : 'ดูการแจ้งเตือนเพิ่มเติม'}
              </button>
            )}
          </div>
          <Link href="/subscriptions" onNavigate={close} prefetch={false} className={`flex items-center gap-2 border-t border-black/10 px-4 py-3 text-sm font-semibold dark:border-white/10 ${focus} ${hover}`}>
            <ListVideo className={`size-4 ${accent}`} aria-hidden="true" /> การติดตาม
            <ChevronRight className={`ml-auto size-4 ${muted}`} aria-hidden="true" />
          </Link>
          </>}
        </section>
      )}
    </div>
  );
}
