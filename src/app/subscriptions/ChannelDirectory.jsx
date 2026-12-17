'use client';

import { useState } from 'react';
import Link from 'next/link';
import { BellOff, ChevronLeft, ChevronRight, Search, UsersRound } from 'lucide-react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import { getChannelHref } from '@/lib/channelHandle';

const size = 8;

export default function ChannelDirectory({ channels }) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const term = query.trim().replace(/^@/, '').toLowerCase();
  const matches = term ? channels.filter(c => [c.name, c.handle].some(v => v?.toLowerCase().includes(term))) : channels;
  const start = offset < matches.length ? offset : 0;
  const arrow = 'rounded-full border border-current/15 p-2 hover:text-brand disabled:opacity-30 disabled:pointer-events-none';
  return (
    <section className="mb-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-2xl font-bold">
          <UsersRound className="text-brand" /> การติดตาม
          <span className="text-sm font-medium opacity-70">{channels.length} ช่อง</span>
        </h1>
        {channels.length > size && (
          <label className="flex w-full items-center gap-2 rounded-full border border-current/15 px-4 py-2 text-sm focus-within:border-brand sm:w-72">
            <Search size={16} />
            <input type="search" aria-label="ค้นหาช่อง" placeholder="ค้นหาช่องหรือ @handle" className="min-w-0 flex-1 outline-none" value={query}
              onChange={e => { setQuery(e.target.value); setOffset(0); }} />
          </label>
        )}
      </div>
      {channels.length > size && (
        <div className="mt-3 flex items-center gap-2 text-sm">
          <span aria-live="polite" className="mr-auto opacity-75">{matches.length ? `${start + 1}–${Math.min(matches.length, start + size)} จาก ${matches.length} ช่อง` : 'ไม่พบช่องที่ค้นหา'}</span>
          <button aria-label="ช่องก่อนหน้า" className={arrow} disabled={!start} onClick={() => setOffset(start - size)}><ChevronLeft size={16} /></button>
          <button aria-label="ช่องถัดไป" className={arrow} disabled={start + size >= matches.length} onClick={() => setOffset(start + size)}><ChevronRight size={16} /></button>
        </div>
      )}
      {matches.length > 0 && (
        <nav aria-label="ช่องที่ติดตาม" className={channels.length > size ? 'mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4' : 'mt-5 flex flex-wrap gap-2'}>
          {matches.slice(start, start + size).map(channel => {
            const name = channel.name || channel.handle || 'ช่องที่ติดตาม';
            const href = getChannelHref(channel.handle);
            const Tag = href ? Link : 'span';
            return (
              <Tag key={channel.id} {...(href ? { href, prefetch: false } : {})}
                className="flex min-w-0 items-center gap-2 rounded-full border border-black/10 bg-black/[.03] py-1.5 pr-3.5 pl-1.5 text-sm font-semibold hover:border-brand dark:border-white/10 dark:bg-white/5">
                {channel.picture ? <BrowserMediaImage alt="" loading="lazy" src={channel.picture} referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-full object-cover" />
                  : <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand/15 text-brand">{name.slice(0, 1)}</span>}
                <span className="truncate">{name}</span>
                {!channel.notifications_enabled && <BellOff size={14} aria-label="ปิดการแจ้งเตือน" className="opacity-70" />}
              </Tag>
            );
          })}
        </nav>
      )}
    </section>
  );
}
