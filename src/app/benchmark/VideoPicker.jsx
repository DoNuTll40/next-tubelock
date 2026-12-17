'use client';

import { useId, useRef, useState } from 'react';
import { Check, Search, Video } from 'lucide-react';
import VideoThumbnailImage from '@/components/VideoThumbnailImage';
import { formatFileSize } from '@/lib/videoEditorUtils';
import { useMaturePreference } from '@/lib/usePosterPreference';
import { mapSearchSuggestionVideo, resolveSearchItemThumbnail } from '@/lib/videoUtils';

function Cover({ video, showPosters, large = false }) {
  const [failed, setFailed] = useState(null);
  const { displayThumbnail } = resolveSearchItemThumbnail(mapSearchSuggestionVideo(video), [], showPosters);
  return (
    <span className={`relative grid aspect-video shrink-0 place-items-center overflow-hidden rounded-lg bg-black/20 ${large ? 'w-24 sm:w-32 xl:w-40' : 'w-20 sm:w-24'}`}>
      {displayThumbnail && failed !== displayThumbnail
        ? <VideoThumbnailImage src={displayThumbnail} loading="lazy" alt="" onError={() => setFailed(displayThumbnail)} />
        : <Video size={18} className="opacity-60" />}
    </span>
  );
}

function durationLabel(seconds) {
  const total = Math.floor(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return null;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return [hours || null, hours ? String(minutes).padStart(2, '0') : minutes, String(total % 60).padStart(2, '0')]
    .filter(value => value !== null).join(':');
}

export function VideoSummary({ video }) {
  const { showPosters } = useMaturePreference();
  const duration = durationLabel(video.duration);
  const specs = [
    video.resolution,
    video.codec,
    Number(video.fps) > 0 && Number(video.fps) + ' fps',
    Number(video.file_size_bytes) > 0 && formatFileSize(video.file_size_bytes),
  ].filter(Boolean);

  return (
    <div className="flex min-w-0 items-center gap-3 sm:gap-4">
      <div className="relative shrink-0">
        <Cover key={video.id} video={video} showPosters={showPosters} large />
        {duration && <span className="absolute right-1 bottom-1 rounded bg-black/85 px-1 text-[11px] font-bold text-white tabular-nums">{duration}</span>}
      </div>
      <div className="min-w-0 space-y-1">
        <p className="truncate text-xs"><b className="text-brand">#{video.id}</b>
          {video.author_name && <span className="opacity-70"> · {video.author_name}</span>}
        </p>
        <p title={video.title} className="line-clamp-2 text-sm font-semibold wrap-anywhere">{video.title}</p>
        <p className="text-xs leading-relaxed opacity-75">{specs.join(' · ')}</p>
      </div>
    </div>
  );
}

export default function VideoPicker({ videos, selected, disabled, onSelect }) {
  const id = useId();
  const input = useRef(null);
  const list = useRef(null);
  const { showPosters } = useMaturePreference();
  const [query, setQuery] = useState(null);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const term = query?.trim().toLowerCase();
  const open = focused && !!term && !disabled;
  const matches = open ? videos.filter(v => String(v.id) === term.replace(/^#/, '') ||
    v.title?.toLowerCase().includes(term) || v.author_name?.toLowerCase().includes(term)) : [];

  function choose(video) {
    input.current.blur();
    onSelect(video.id);
  }

  function onKeyDown(e) {
    if (!open || e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      input.current.blur();
    } else if (matches.length && e.key === 'Enter') {
      e.preventDefault();
      choose(matches[Math.max(active, 0)]);
    } else if (matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? (active + 1) % matches.length : (active <= 0 ? matches.length - 1 : active - 1);
      setActive(next);
      list.current.children[next].scrollIntoView({ block: 'nearest' });
    }
  }

  return (
    <div className="relative mt-3">
      <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 opacity-60" />
      <input ref={input} type="search" role="combobox" aria-label="ค้นหาวิดีโอ" aria-autocomplete="list"
        aria-expanded={open} aria-controls={open ? id : undefined}
        aria-activedescendant={open && active >= 0 ? id + active : undefined}
        value={query ?? selected?.title ?? ''} disabled={disabled} autoComplete="off"
        onChange={e => { setQuery(e.target.value); setActive(-1); if (list.current) list.current.scrollTop = 0; }}
        onFocus={e => { setFocused(true); e.target.select(); }}
        onBlur={() => { setFocused(false); setActive(-1); setQuery(null); }} onKeyDown={onKeyDown}
        placeholder="ค้นหาชื่อวิดีโอ ช่อง หรือ #ID"
        className="w-full rounded-xl border border-current/15 bg-black/5 py-3 pr-4 pl-11 text-base focus:outline-brand sm:text-sm dark:bg-black/30" />
      {open && (
        <div ref={list} id={id} role="listbox" aria-label="วิดีโอในฟีด"
          className="absolute inset-x-0 top-full z-30 mt-2 max-h-[min(44dvh,24rem)] overflow-y-auto overscroll-contain rounded-2xl border border-black/10 bg-white p-1.5 shadow-[0_16px_36px_rgba(0,0,0,0.45)] dark:border-white/10 dark:bg-[#212121]">
          {!matches.length && <p className="p-4 text-sm opacity-70">ไม่พบวิดีโอในฟีด</p>}
          {matches.map((v, i) => {
            const chosen = String(v.id) === String(selected?.id);
            return (
              <div key={v.id} id={id + i} role="option" aria-selected={chosen}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(v)}
                className={`flex cursor-pointer items-center gap-3 rounded-xl p-2 hover:bg-brand/10 ${active === i ? 'bg-brand/15' : ''}`}>
                <Cover video={v} showPosters={showPosters} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-semibold wrap-anywhere">{v.title}</span>
                  <span className="mt-1 block truncate text-xs"><b className="text-brand">#{v.id}</b>
                    <span className="opacity-70">{[v.author_name, v.resolution].filter(Boolean).map(x => ' · ' + x).join('')}</span>
                  </span>
                </span>
                {chosen && <Check size={16} className="shrink-0 text-brand" />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
