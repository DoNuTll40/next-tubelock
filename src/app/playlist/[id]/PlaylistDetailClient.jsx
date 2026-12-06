'use client';

import Image from 'next/image';
import { extractDominantColor } from '@/lib/colorExtractor';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { motion, Reorder, useDragControls, useReducedMotion } from 'framer-motion';
import {
  ArrowDown, ArrowUp, GripVertical, ListVideo, Pencil, Play,
  Share2, Shuffle, Trash2, UserRound,
} from 'lucide-react';
import VideoCard from '@/components/VideoCard';
import { PlaylistCover, PlaylistVisibility } from '@/components/playlist/PlaylistCard';
import PlaylistFormModal, { PlaylistDeleteModal } from '@/components/playlist/PlaylistFormModal';
import { requestPlaylistJson } from '@/components/playlist/PlaylistPicker';
import { AnimatedTabs, AnimatedTabPanel } from '@/components/ui/AnimatedTabs';
import { usePosterPreference } from '@/lib/usePosterPreference';
import { isMatureVideo, protectVideoPoster } from '@/lib/videoUtils';

const statusLabels = {
  FAILED: 'ประมวลผลไม่สำเร็จ',
  PROCESSING: 'กำลังประมวลผล',
  QUEUED: 'รอประมวลผล',
  TRANSCODING: 'กำลังแปลงวิดีโอ',
  UPLOADING: 'กำลังอัปโหลด',
};
const primaryAction = 'inline-flex min-h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#FF7A00] px-4 text-sm font-semibold text-white hover:bg-[#E56E00] dark:hover:bg-[#FF8C1A]';
const secondaryAction = 'inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#0000000a] px-4 text-sm font-medium hover:bg-[#00000012] dark:bg-white/10 dark:hover:bg-white/15';
const disabledAction = 'disabled:cursor-default disabled:opacity-40';
const PLAYLIST_TABS = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'videos', label: 'วิดีโอ' },
  { id: 'shorts', label: 'Shorts' },
];

function isPlayable(item) {
  return item.status == null || item.status === 'READY';
}

function watchUrl(item, index, routeKey, shuffle = false) {
  return `/watch/${item.slug}?list=${encodeURIComponent(routeKey)}&index=${index + 1}${shuffle ? '&shuffle=1' : ''}`;
}

function formatTotalDuration(duration) {
  const seconds = Math.max(0, Math.floor(duration));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return minutes ? `${hours} ชม. ${minutes} นาที` : `${hours} ชม.`;
  return minutes ? `${minutes} นาที` : `${seconds} วินาที`;
}

function PlaylistReorderRow({ itemId, showHandle, disabled, dragging, onDragStart, onDragEnd, reducedMotion, children }) {
  const dragControls = useDragControls();

  return (
    <Reorder.Item
      value={itemId}
      layout="position"
      dragListener={false}
      dragControls={dragControls}
      dragMomentum={false}
      dragTransition={reducedMotion ? { type: false } : { bounceStiffness: 520, bounceDamping: 42 }}
      transition={{ layout: { duration: reducedMotion ? 0 : 0.2, ease: [0.2, 0.75, 0.25, 1] } }}
      onDragStart={() => onDragStart(itemId, () => dragControls.stop())}
      onDragEnd={(event) => onDragEnd(itemId, event)}
      className={`relative flex items-center gap-1 rounded-xl sm:gap-2 motion-safe:transition-[background-color,box-shadow] motion-safe:duration-150 ${dragging
        ? 'cursor-grabbing bg-[#F8F5EF] shadow-[0_8px_20px_-8px_#0006,inset_0_0_0_1px_#ff7a0060] dark:bg-[#282521] dark:shadow-[0_8px_20px_-8px_#000c,inset_0_0_0_1px_#ff7a0060]'
        : ''}`}
    >
      {showHandle && (
        <span
          aria-hidden="true"
          onPointerDown={(event) => {
            if (disabled || event.button !== 0) return;
            event.preventDefault();
            dragControls.start(event);
          }}
          title="ลากเพื่อจัดลำดับ"
          className={`hidden size-6 shrink-0 touch-none select-none items-center justify-center lg:flex ${dragging
            ? 'cursor-grabbing text-[#C95500] dark:text-[#FF9E40]'
            : 'text-black/45 dark:text-white/45'} ${disabled || dragging ? '' : 'cursor-grab'}`}
        >
          <GripVertical className="size-4" />
        </span>
      )}
      {children}
    </Reorder.Item>
  );
}

export default function PlaylistDetailClient({ initialPlaylist, initialItems }) {
  const router = useRouter();
  const tabsId = useId();
  const reducedMotion = useReducedMotion();
  const [playlist, setPlaylist] = useState(initialPlaylist);
  const [coverColor, setCoverColor] = useState(null);
  const [items, setItems] = useState(initialItems);
  const [dialog, setDialog] = useState(null);
  const [activeTab, setActiveTab] = useState('all'); // 'all' | 'videos' | 'shorts'
  const [notice, setNotice] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [dragPreview, setDragPreview] = useState(null);
  const dragSession = useRef(null);
  const reorderList = useRef(null);
  const mutations = useRef({
    active: true,
    confirmedItems: initialItems,
    visibleItems: initialItems,
    pendingOrder: null,
    orderRequest: null,
    orderTimer: null,
    removing: false,
    recovering: false,
  });
  const endpoint = `/api/playlists/${encodeURIComponent(playlist.route_key)}`;

  const publishItems = useCallback((nextItems) => {
    mutations.current.visibleItems = nextItems;
    if (mutations.current.active) setItems(nextItems);
  }, []);

  const cancelDrag = useCallback(() => {
    const session = dragSession.current;
    if (!session) return;

    dragSession.current = null;
    setDragPreview(null);
    session.stop();
  }, []);

  const refreshItems = useCallback(async () => {
    const state = mutations.current;
    if (!state.active) return;
    state.recovering = true;
    cancelDrag();
    setRecovering(true);
    publishItems(state.confirmedItems);
    try {
      const current = await requestPlaylistJson(endpoint, { cache: 'no-store' }, 'โหลดเพลย์ลิสต์ไม่สำเร็จ');
      state.confirmedItems = current.items;
      publishItems(current.items);
    } catch {
      // The last successfully saved order is already on screen.
    } finally {
      state.recovering = false;
      if (state.active) setRecovering(false);
    }
  }, [cancelDrag, endpoint, publishItems]);

  const savePendingOrder = useCallback(function saveOrder() {
    const state = mutations.current;
    if (state.orderRequest) return state.orderRequest;
    if (!state.pendingOrder) return Promise.resolve();

    const orderedItems = state.pendingOrder;
    state.pendingOrder = null;
    const body = JSON.stringify({ orderedVideoIds: orderedItems.map((item) => item.id) });
    state.orderRequest = requestPlaylistJson(
      `${endpoint}/items/reorder`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: body.length < 60000,
      },
      'บันทึกลำดับวิดีโอไม่สำเร็จ',
    ).then(() => {
      state.confirmedItems = orderedItems;
    }).catch(async (error) => {
      clearTimeout(state.orderTimer);
      state.orderTimer = null;
      state.pendingOrder = null;
      if (state.active) setNotice({ message: error.message, error: true });
      await refreshItems();
    }).finally(() => {
      state.orderRequest = null;
      if (!state.orderTimer && state.pendingOrder) void saveOrder();
    });
    return state.orderRequest;
  }, [endpoint, refreshItems]);

  useEffect(() => {
    const state = mutations.current;
    state.active = true;
    return () => {
      state.active = false;
      clearTimeout(state.orderTimer);
      state.orderTimer = null;
      if (state.pendingOrder) void savePendingOrder();
    };
  }, [savePendingOrder]);

  const isDragging = dragPreview !== null;
  useEffect(() => {
    if (!isDragging) return;

    function cancelOnEscape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      cancelDrag();
    }

    window.addEventListener('keydown', cancelOnEscape);
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('keydown', cancelOnEscape);
      window.removeEventListener('blur', cancelDrag);
    };
  }, [cancelDrag, isDragging]);

  function moveItem(itemId, toIndex) {
    const state = mutations.current;
    if (state.removing || state.recovering || dragSession.current) return;

    const fromIndex = state.visibleItems.findIndex((item) => item.id === itemId);
    if (fromIndex < 0 || fromIndex === toIndex || toIndex < 0 || toIndex >= state.visibleItems.length) return;

    const next = [...state.visibleItems];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    publishItems(next);
    setNotice(null);
    state.pendingOrder = next;
    clearTimeout(state.orderTimer);
    state.orderTimer = setTimeout(() => {
      state.orderTimer = null;
      void savePendingOrder();
    }, 300);
  }

  function moveBy(itemId, offset) {
    const index = mutations.current.visibleItems.findIndex((item) => item.id === itemId);
    moveItem(itemId, index + offset);
  }

  function startDrag(itemId, stop) {
    const state = mutations.current;
    if (!state.active || state.removing || state.recovering || dragSession.current) {
      stop();
      return;
    }

    const originalItems = state.visibleItems;
    dragSession.current = {
      itemId,
      originalItems,
      itemsById: new Map(originalItems.map((item) => [item.id, item])),
      draftItems: originalItems,
      stop,
    };
    setDragPreview({ itemId, items: originalItems });
  }

  function previewOrder(ids) {
    const session = dragSession.current;
    if (!session) return;

    session.draftItems = ids.map((id) => session.itemsById.get(id));
    setDragPreview({ itemId: session.itemId, items: session.draftItems });
  }

  function finishDrag(itemId, event) {
    const session = dragSession.current;
    if (session?.itemId !== itemId) return;

    dragSession.current = null;
    setDragPreview(null);
    const list = reorderList.current;
    const dropTarget = event.type === 'pointerup' && list?.ownerDocument.elementFromPoint(event.clientX, event.clientY);
    if (dropTarget && list.contains(dropTarget) && mutations.current.visibleItems === session.originalItems) {
      moveItem(itemId, session.draftItems.findIndex((item) => item.id === itemId));
    }
  }

  async function removeItem(item) {
    const state = mutations.current;
    if (state.removing || state.recovering || dragSession.current) return;

    state.removing = true;
    setRemoving(true);
    setNotice(null);
    clearTimeout(state.orderTimer);
    state.orderTimer = null;
    try {
      while (state.orderRequest || state.pendingOrder) {
        await savePendingOrder();
      }
      if (!state.active) return;

      const next = state.visibleItems.filter((video) => video.id !== item.id);
      publishItems(next);
      await requestPlaylistJson(
        `${endpoint}/items?videoId=${item.id}`,
        { method: 'DELETE' },
        'นำวิดีโอออกจากเพลย์ลิสต์ไม่สำเร็จ',
      );
      state.confirmedItems = next;
      if (state.active) setNotice({ message: 'นำวิดีโอออกจากเพลย์ลิสต์แล้ว' });
    } catch (error) {
      if (state.active) setNotice({ message: error.message, error: true });
      await refreshItems();
    } finally {
      state.removing = false;
      if (state.active) setRemoving(false);
    }
  }

  async function sharePlaylist() {
    try {
      const url = new URL(`/playlist/${encodeURIComponent(playlist.route_key)}`, window.location.origin);
      if (navigator.share) {
        await navigator.share({ title: playlist.title, url: url.href });
      } else {
        await navigator.clipboard.writeText(url.href);
        setNotice({ message: 'คัดลอกลิงก์เพลย์ลิสต์แล้ว' });
      }
    } catch (error) {
      if (error.name !== 'AbortError') setNotice({ message: 'แชร์เพลย์ลิสต์ไม่สำเร็จ', error: true });
    }
  }

  const routeKey = playlist.route_key;
  const firstPlayableIndex = items.findIndex(isPlayable);
  const firstPlayable = items[firstPlayableIndex];
  const cover = items.find((item) => !isMatureVideo(item)) || items[0];
  const coverIsMature = isMatureVideo(cover);
  const allow18PlusCover = usePosterPreference(coverIsMature);
  const coverInfo = {
    cover_video_id: cover?.id || null,
    preview_thumbnail: cover
      ? protectVideoPoster(cover).thumbnail_url || `/streams/stream_vid_${cover.id}/poster.jpg`
      : '',
    preview_is_mature: coverIsMature,
  };
  const tintSource = coverIsMature
    ? (allow18PlusCover && cover?.id ? `/api/videos/${cover.id}/poster` : null)
    : coverInfo.preview_thumbnail;
  const tint = coverColor?.src === tintSource ? coverColor?.rgb : null;
  const totalDuration = items.reduce((total, item) => total + Number(item.duration || 0), 0);
  const canEdit = playlist.can_manage && playlist.kind === 'normal';
  const controlsDisabled = removing || recovering;

  function playShuffled() {
    const playableIndices = items.flatMap((item, index) => isPlayable(item) ? [index] : []);
    if (!playableIndices.length) return;
    const index = playableIndices[Math.floor(Math.random() * playableIndices.length)];
    router.push(watchUrl(items[index], index, routeKey, true));
  }

  return (
    <section className="mx-auto grid w-full max-w-[1380px] gap-3 px-3 py-4 sm:gap-5 sm:px-6 sm:py-6 lg:h-[calc(100dvh_-_3.5rem)] lg:grid-cols-[minmax(260px,1fr)_minmax(0,2fr)] lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)] xl:gap-8">
      <div
        className="relative isolate -mx-3 -mt-4 min-w-0 overflow-hidden rounded-none bg-transparent px-4 pt-4 pb-5 sm:mx-0 sm:mt-0 sm:rounded-2xl sm:p-5 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain"
        style={tint ? { '--playlist-cover-color': tint } : undefined}
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden [mask-image:linear-gradient(to_bottom,black_0%,rgba(0,0,0,0.45)_55%,transparent_88%)]">
          {tint ? (
            <div className="absolute inset-0 bg-[rgba(var(--playlist-cover-color),0.20)] dark:bg-[rgba(var(--playlist-cover-color),0.38)]" />
          ) : !tintSource ? (
            <div className="absolute inset-0 bg-black/[0.04] dark:bg-white/[0.06]" />
          ) : null}
          {tintSource && !tint && (
            <Image src={tintSource} alt="" fill unoptimized className="scale-125 object-cover opacity-20 blur-[64px] dark:opacity-35" />
          )}
        </div>
        <PlaylistCover
          playlist={coverInfo}
          className="rounded-xl shadow-lg"
          onLoad={tintSource ? ({ currentTarget }) => {
            const color = extractDominantColor(currentTarget);
            if (color) setCoverColor({ src: tintSource, rgb: color.rgb });
          } : undefined}
        />
        <h1 className="mt-4 break-words text-2xl font-bold leading-tight sm:text-3xl">{playlist.title}</h1>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
              {playlist.owner_name && (
                <div className="flex min-w-0 items-center gap-2 font-medium">
                  <span className="relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#F4F0E8] dark:bg-[#222222]">
                    {playlist.owner_picture
                      ? <Image src={playlist.owner_picture} alt="" fill sizes="24px" unoptimized className="object-cover" />
                      : <UserRound aria-hidden="true" className="size-3.5 opacity-55" />}
                  </span>
                  <span className="truncate">{playlist.owner_name}</span>
                </div>
              )}
              <PlaylistVisibility visibility={playlist.visibility} />
            </div>
            <p className="mt-1 text-xs text-black/60 dark:text-white/60 sm:text-sm">
              วิดีโอ {items.length.toLocaleString('th-TH')} รายการ
              {items.length > 0 && ` · ${formatTotalDuration(totalDuration)}`}
            </p>
          </div>

          {/* Compact YouTube-style circular utility actions beside metadata */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={sharePlaylist}
              title="แชร์เพลย์ลิสต์"
              aria-label="แชร์เพลย์ลิสต์"
              className="inline-flex size-9 items-center justify-center rounded-full bg-black/[0.06] hover:bg-black/[0.12] dark:bg-white/10 dark:hover:bg-white/15 transition cursor-pointer"
            >
              <Share2 aria-hidden="true" className="size-4" />
            </button>
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => setDialog('edit')}
                  title="แก้ไขเพลย์ลิสต์"
                  aria-label="แก้ไขเพลย์ลิสต์"
                  className="inline-flex size-9 items-center justify-center rounded-full bg-black/[0.06] hover:bg-black/[0.12] dark:bg-white/10 dark:hover:bg-white/15 transition cursor-pointer"
                >
                  <Pencil aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => setDialog('delete')}
                  title="ลบเพลย์ลิสต์"
                  aria-label="ลบเพลย์ลิสต์"
                  className="inline-flex size-9 items-center justify-center rounded-full bg-black/[0.06] text-rose-600 hover:bg-rose-50 disabled:opacity-40 dark:bg-white/10 dark:text-rose-400 dark:hover:bg-rose-500/20 transition cursor-pointer"
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </button>
              </>
            )}
          </div>
        </div>
        {playlist.description && (
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-black/75 dark:text-white/75">
            {playlist.description}
          </p>
        )}
        <div className="mt-4 flex items-center gap-2.5">
          {firstPlayable ? (
            <Link href={watchUrl(firstPlayable, firstPlayableIndex, routeKey)} prefetch={false} className={primaryAction}>
              <Play aria-hidden="true" className="size-4 fill-current" />
              เล่นทั้งหมด
            </Link>
          ) : (
            <button type="button" disabled className={`${primaryAction} ${disabledAction}`}>
              <Play aria-hidden="true" className="size-4 fill-current" />
              เล่นทั้งหมด
            </button>
          )}
          <button
            type="button"
            onClick={playShuffled}
            disabled={!firstPlayable}
            className={`${secondaryAction} flex-1 ${disabledAction}`}
          >
            <Shuffle aria-hidden="true" className="size-4" />
            สุ่มเล่น
          </button>
        </div>
      </div>

      {/* Keep room for the compact card hover background beside the scrollbar. */}
      <motion.div layoutScroll className="min-w-0 lg:min-h-0 lg:overflow-x-hidden lg:overflow-y-auto lg:overscroll-contain lg:pe-1">
        {notice && (
          <div
            role={notice.error ? 'alert' : 'status'}
            className={`mb-3 rounded-xl px-4 py-2.5 text-sm ${notice.error
              ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
              : 'bg-[#F4F0E8] dark:bg-[#222222]'}`}
          >
            {notice.message}
          </div>
        )}
        {(() => {
          const hasShorts = items.some((item) => String(item.category || '').toLowerCase() === 'shorts');
          const effectiveTab = hasShorts ? activeTab : 'all';
          const displayedEntries = (dragPreview?.items ?? items)
            .map((item, originalIndex) => ({ item, originalIndex }))
            .filter(({ item }) => {
              const isShort = String(item.category || '').toLowerCase() === 'shorts';
              if (effectiveTab === 'shorts') return isShort;
              if (effectiveTab === 'videos') return !isShort;
              return true;
            });
          const allowReorder = playlist.can_manage && effectiveTab === 'all';
          const List = playlist.can_manage ? Reorder.Group : 'ol';
          const Row = playlist.can_manage ? PlaylistReorderRow : 'li';

          return (
            <>
              {hasShorts && (
                <AnimatedTabs
                  id={tabsId}
                  label="หมวดวิดีโอในเพลย์ลิสต์"
                  tabs={PLAYLIST_TABS}
                  value={effectiveTab}
                  onChange={(value) => {
                    cancelDrag();
                    setActiveTab(value);
                  }}
                  variant="pill"
                  className="mb-3"
                />
              )}

              <AnimatedTabPanel id={hasShorts ? tabsId : undefined} value={effectiveTab}>
                {displayedEntries.length ? (
                  <List
                    aria-label="วิดีโอในเพลย์ลิสต์"
                    className="flex flex-col gap-1.5"
                    {...(playlist.can_manage ? {
                      as: 'ol',
                      axis: 'y',
                      ref: reorderList,
                      values: displayedEntries.map(({ item }) => item.id),
                      onReorder: previewOrder,
                    } : {})}
                  >
                    {displayedEntries.map(({ item, originalIndex }) => {
                      const playable = isPlayable(item);
                      const statusBadge = !playable ? (
                        <span
                          className={`inline-block rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                            item.status === 'FAILED'
                              ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                              : 'bg-[#FFF4EB] text-[#9C4900] dark:bg-[#FF7A00]/15 dark:text-[#FF9E40]'
                          }`}
                        >
                          {statusLabels[item.status] || 'ยังไม่พร้อมเล่น'}
                        </span>
                      ) : null;

                      const extraMenuItems = playlist.can_manage
                        ? [
                            ...(allowReorder
                              ? [
                                  {
                                    label: 'เลื่อนขึ้น',
                                    icon: ArrowUp,
                                    disabled: controlsDisabled || isDragging || originalIndex === 0,
                                    onClick: () => moveBy(item.id, -1),
                                  },
                                  {
                                    label: 'เลื่อนลง',
                                    icon: ArrowDown,
                                    disabled: controlsDisabled || isDragging || originalIndex === items.length - 1,
                                    onClick: () => moveBy(item.id, 1),
                                  },
                                ]
                              : []),
                            {
                              label: `นำออกจาก ${playlist.title}`,
                              icon: Trash2,
                              danger: true,
                              disabled: controlsDisabled || isDragging,
                              onClick: () => void removeItem(item),
                            },
                          ]
                        : null;

                      return (
                        <Row
                          key={item.id}
                          {...(playlist.can_manage ? {
                            itemId: item.id,
                            showHandle: allowReorder,
                            disabled: controlsDisabled || isDragging,
                            dragging: dragPreview?.itemId === item.id,
                            onDragStart: startDrag,
                            onDragEnd: finishDrag,
                            reducedMotion,
                          } : { className: 'relative flex items-center gap-1 sm:gap-2' })}
                        >
                          <span
                            aria-hidden="true"
                            className="w-5 shrink-0 text-center text-xs tabular-nums text-black/50 dark:text-white/50 sm:w-6"
                          >
                            {originalIndex + 1}
                          </span>
                          <VideoCard
                            video={item}
                            compact
                            href={watchUrl(item, originalIndex, routeKey)}
                            disabledLink={!playable}
                            statusBadge={statusBadge}
                            extraMenuItems={extraMenuItems}
                            showNotInterested={false}
                            className={`flex-1 min-w-0 ${isDragging ? 'pointer-events-none' : ''}`}
                          />
                        </Row>
                      );
                    })}
                  </List>
                ) : (
                  <div className="flex min-h-52 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[#EFECE6] text-sm text-black/60 dark:border-white/10 dark:text-white/60">
                    <ListVideo aria-hidden="true" className="size-8 text-[#FF7A00]" />
                    {items.length ? 'ไม่มีวิดีโอในหมวดนี้' : 'ยังไม่มีวิดีโอในเพลย์ลิสต์นี้'}
                  </div>
                )}
              </AnimatedTabPanel>
            </>
          );
        })()}
      </motion.div>

      {dialog === 'edit' && (
        <PlaylistFormModal
          playlist={playlist}
          onClose={() => setDialog(null)}
          onSaved={(updated) => setPlaylist((current) => ({ ...current, ...updated }))}
        />
      )}
      {dialog === 'delete' && (
        <PlaylistDeleteModal
          playlist={playlist}
          onClose={() => setDialog(null)}
          onDeleted={() => router.replace('/playlists')}
        />
      )}
    </section>
  );
}
