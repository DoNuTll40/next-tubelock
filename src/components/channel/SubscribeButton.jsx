'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BellOff, BellRing, Check, ChevronDown, LoaderCircle, Plus, UserMinus } from 'lucide-react';
import styles from './SubscribeButton.module.css';

export function useChannelSubscription({ viewerId, target, initialSubscribed, initialCount, initialNotificationsEnabled = true }) {
  const router = useRouter();
  const key = `${viewerId}:${target}`;
  const [update, setUpdate] = useState(null);
  // The watch player can change channels without remounting the page.
  if (update && update.key !== key) setUpdate(null);
  const subscribed = update?.subscribed ?? Boolean(initialSubscribed);
  const subscriberCount = update?.subscriberCount ?? Number(initialCount || 0);
  const notificationsEnabled = update?.notificationsEnabled ?? initialNotificationsEnabled;

  async function save(preference) {
    if (update?.pending || !target) return;
    const login = () => router.push('/login?from=' + encodeURIComponent(location.pathname + location.search));
    if (!viewerId) return login();

    const previous = { subscribed, subscriberCount, notificationsEnabled };
    const request = { key, ...previous, pending: true };
    setUpdate(request);
    // Ignore a late response if the viewer navigated away or made a newer request.
    const finish = (result) => setUpdate(current => current === request ? { key, ...result } : current);
    try {
      const setting = typeof preference === 'boolean';
      const response = await fetch(`/api/channels/${encodeURIComponent(target)}/subscribe`, {
        method: setting ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setting ? { notificationsEnabled: preference } : { subscribed: !subscribed }),
      });
      if (response.status === 401) {
        finish(previous);
        return login();
      }
      const data = await response.json();
      if (!response.ok || !data?.success || typeof data.subscribed !== 'boolean') {
        const error = typeof data?.error === 'string' && data.error ? data.error : 'บันทึกไม่สำเร็จ ลองอีกครั้ง';
        finish({ ...previous, error });
        return;
      }
      finish({
        subscribed: data.subscribed,
        notificationsEnabled: data.notificationsEnabled ?? notificationsEnabled,
        subscriberCount: Number(data.subscriberCount ?? subscriberCount),
        changed: data.subscribed !== subscribed,
      });
    } catch {
      finish({ ...previous, error: 'บันทึกไม่สำเร็จ ลองอีกครั้ง' });
    }
  }

  return {
    subscriberCount,
    buttonProps: {
      subscribed, notificationsEnabled, onChange: save, pending: !!update?.pending,
      changed: update?.changed, error: update?.error, disabled: !target,
    },
  };
}

export default function SubscribeButton({ subscribed, notificationsEnabled, pending, changed, onChange, disabled, error, compact = false }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const container = useRef(null);
  const trigger = useRef(null);
  const Icon = pending ? LoaderCircle : !subscribed ? Plus : notificationsEnabled ? BellRing : BellOff;
  const motion = changed ? (subscribed ? 'follow' : 'unfollow') : undefined;
  const label = subscribed ? `ติดตามแล้ว · ${notificationsEnabled ? 'แจ้งเตือนทั้งหมด' : 'ปิดการแจ้งเตือน'}` : 'ติดตาม';
  useEffect(() => {
    if (!open) return;
    const dismiss = (event) => {
      if (!container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function choose(preference) {
    close();
    if (preference !== notificationsEnabled) onChange(preference);
  }
  return (
    <div ref={container} className={`relative shrink-0 ${compact ? 'ml-3' : ''}`}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}>
      <button
        ref={trigger}
        type="button"
        onClick={() => {
          if (pending) return;
          if (subscribed) setOpen(!open);
          else onChange();
        }}
        disabled={disabled}
        aria-disabled={pending || disabled}
        aria-busy={pending}
        aria-expanded={subscribed ? open : undefined}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={label}
        data-motion={motion}
        className={`${styles.button} relative inline-grid place-items-center rounded-full font-bold whitespace-nowrap shadow-xs focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand disabled:opacity-60
          ${compact ? 'h-9 px-3.5 text-xs' : 'h-10 px-5 text-xs sm:text-sm'}
          ${pending ? 'cursor-wait' : 'cursor-pointer'}
          ${subscribed
            ? 'bg-[#ffead6] text-[#873d00] dark:bg-[#3c2819] dark:text-[#ffbf85] hover:bg-[#ffdfbc] dark:hover:bg-[#50331c]'
            : 'bg-[#101010] text-white hover:bg-[#292929] dark:bg-[#f5f5f5] dark:text-[#101010] dark:hover:bg-white'}`}
      >
        {/* Reserve the wider label so the channel name and adjacent controls never jump. */}
        <span aria-hidden="true" className="invisible col-start-1 row-start-1 pl-[2.625rem]">ติดตามแล้ว</span>
        <span aria-hidden="true" className="col-start-1 row-start-1 inline-flex items-center gap-1.5">
          <Icon strokeWidth={2.4}
            className={`${styles.icon} size-4 ${pending ? 'motion-safe:animate-spin' : subscribed && notificationsEnabled ? 'fill-current' : ''}`} />
          <span className={styles.label}>{subscribed ? 'ติดตามแล้ว' : 'ติดตาม'}</span>
          {subscribed && <ChevronDown className={`size-3.5 motion-safe:transition-transform ${open ? 'rotate-180' : ''}`} />}
        </span>
        {motion === 'follow' && (
          <span className={`${styles.burst} motion-reduce:hidden`} aria-hidden="true">
            <i /><i /><i /><i /><i /><i />
          </span>
        )}
      </button>
      {open && subscribed && (
        <div id={menuId} role="group" aria-label="แจ้งเตือนจากช่องนี้"
          className={`absolute top-full z-40 mt-2 w-56 rounded-2xl border border-black/10 bg-white p-1.5 text-left text-sm font-medium text-[#171717] shadow-xl dark:border-white/10 dark:bg-[#222] dark:text-white ${compact ? 'right-0' : 'left-0'}`}>
          <p className="px-3 pt-2 pb-1 text-xs text-[#666] dark:text-[#aaa]">แจ้งเตือนจากช่องนี้</p>
          {[[true, BellRing, 'ทั้งหมด'], [false, BellOff, 'ปิดการแจ้งเตือน']].map(([value, Glyph, text]) => (
            <button key={text} type="button" aria-pressed={notificationsEnabled === value} onClick={() => choose(value)}
              className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 aria-pressed:bg-brand/10 aria-pressed:text-[#ad4b00] dark:hover:bg-white/10 dark:aria-pressed:text-[#ffb26a]">
              <Glyph size={17} />{text}{notificationsEnabled === value && <Check className="ml-auto" size={16} />}
            </button>
          ))}
          <div className="mx-2 my-1 border-t border-black/10 dark:border-white/10" />
          <button type="button" onClick={() => choose()} className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
            <UserMinus size={17} />เลิกติดตาม
          </button>
        </div>
      )}
      {error && (
        <span role="alert" className={`pointer-events-none absolute top-full z-20 mt-1 w-max max-w-48 rounded-lg bg-[#292929] px-3 py-2 text-xs text-white shadow-md ${compact ? 'right-0' : 'left-0'}`}>
          {error}
        </span>
      )}
    </div>
  );
}
