'use client';

import BrowserMediaImage from '@/components/BrowserMediaImage';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  Play,
  Clock,
  MoreVertical,
  Layers,
  Trash2,
  Loader2,
  Copy,
  ListPlus,
  Bookmark,
  Share2,
  LockKeyhole,
  Pencil,
  EyeOff,
  RotateCcw
} from 'lucide-react';
import { memo, useState, useRef, useEffect, useId, useCallback } from 'react';
import { createPortal } from 'react-dom';
import HoverVideoPreview from '@/components/HoverVideoPreview';
import {
  claimActivePreview,
  registerMobilePreviewTarget,
  releaseActivePreview,
  useFeedPreviewMode,
  useIsActivePreviewOwner,
  useIsMobilePreviewSuppressed,
} from '@/lib/hoverPreviewPreference';
import { formatResolutionBadge, encodeVideoSlug, isMatureVideo, getVideoResumeTime } from '@/lib/videoUtils';
import { formatThaiRelativeTime, formatThaiViews } from '@/lib/formatThaiMeta';
import { extractDominantColor } from '@/lib/colorExtractor';
import { prewarmVideoSourceClient, invalidateClientVideoCache, preloadHlsModule } from '@/lib/playbackResolver';
import { usePosterReveal } from '@/lib/usePosterReveal';
import { usePosterPreference } from '@/lib/usePosterPreference';
import { useVideoWatchProgress } from '@/lib/useVideoWatchProgress';
import { useSession } from '@/context/SessionContext';
import { isGlobalMiniplayerActive, primeGlobalWatchVideo } from '@/context/GlobalPlayerContext';
import DeleteVideoModal from '@/components/DeleteVideoModal';

const SaveToPlaylistModal = dynamic(() => import('@/components/playlist/SaveToPlaylistModal'), { ssr: false });

// Module-level Set: track which video IDs are already pre-warmed this session
const preWarmedIds = new Set();

function VideoCard({
  video,
  replace = false,
  compact = false,
  half = false,
  onDelete = null,
  href = null,
  enablePrewarm = true,
  progressPctOverride = null,
  thumbnailOverlay = null,
  renderMeta = null,
  renderMenu = null,
  isMenuOpen = false,
  extraMenuItems = null,
  disabledLink = false,
  disableAutoPreview = false,
  statusBadge = null,
  showNotInterested = true,
  className = '',
}) {
  const router = useRouter();
  const [showMenu, setShowMenu] = useState(false);
  const [showPlaylistModal, setShowPlaylistModal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [playlistNotice, setPlaylistNotice] = useState(null);
  const [imgError, setImgError] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [dominantColor, setDominantColor] = useState(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const imgRef = useRef(null);
  const thumbnailRef = useRef(null);
  const hoverTimerRef = useRef(null);
  const previewTimerRef = useRef(null);
  const isInsideThumbnailRef = useRef(false);
  const previewOwnerId = useId();
  const feedPreviewMode = useFeedPreviewMode();
  const isActivePreview = useIsActivePreviewOwner(previewOwnerId);
  const isMobilePreviewBlocked = useIsMobilePreviewSuppressed();

  // 18+ / Mature Content Filter preference (Global settings + per-card reveal)
  const isMature = isMatureVideo(video);
  const session = useSession();
  const isLoggedIn = Boolean(session);
  const canEdit = Boolean(
    session?.isAdmin || (session?.id && video?.user_id === session.id)
  );
  const allow18Plus = usePosterPreference(isMature);
  const videoId = video.id;
  const { poster: currentPoster, revealPoster } = usePosterReveal(isMature ? videoId : null, !allow18Plus);
  const posterReady = currentPoster?.status === 'ready';
  const showRestriction = isMature && !allow18Plus && !posterReady;
  const canRevealPoster = showRestriction && isLoggedIn;

  const renderRestriction = (small = false) => {
    if (!showRestriction) return null;

    const badgeLabel = (
      <span className={`flex items-center gap-1.5 font-semibold ${small ? '' : 'mb-1'}`}>
        <LockKeyhole aria-hidden="true" className="size-3.5 text-[#FF9A40]" />
        เนื้อหาจำกัดอายุ 18+
      </span>
    );

    if (!isLoggedIn) {
      return (
        <div
          aria-hidden="true"
          className={`absolute inset-0 z-20 flex flex-col items-center justify-center bg-[url('/images/restricted-poster.svg')] bg-cover bg-center p-2 text-white pointer-events-none ${small ? 'text-[11px]' : 'text-sm'}`}
        >
          {badgeLabel}
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={() => void revealPoster(currentPoster?.status === 'failed')}
        onMouseDown={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
        disabled={currentPoster?.status === 'loading'}
        aria-busy={currentPoster?.status === 'loading'}
        className={`absolute inset-0 z-20 flex flex-col items-center justify-center gap-1.5 bg-[url('/images/restricted-poster.svg')] bg-cover bg-center p-2 text-white focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[#FF7A00] ${small ? 'text-[11px]' : 'text-sm'} disabled:cursor-wait cursor-pointer group/reveal`}
      >
        {badgeLabel}
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FF7A00]/35 bg-[#21160f] px-3 py-1 text-[11px] font-medium transition-colors group-hover/reveal:bg-[#38200f]" aria-live="polite">
          {currentPoster?.status === 'loading' ? (
            <><Loader2 aria-hidden="true" className="size-3 animate-spin" />กำลังโหลดภาพปก</>
          ) : currentPoster?.status === 'failed' ? 'ลองโหลดภาพปกอีกครั้ง' : 'แสดงภาพปก'}
        </span>
      </button>
    );
  };

  const handlePrimeCardClick = (e) => {
    if (
      !e.defaultPrevented &&
      e.button === 0 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey
    ) {
      handlePreWarmImmediate();
      if (typeof watchUrl === 'string' && watchUrl.startsWith('/watch/') && safeId) {
        const isAlreadyOnWatchPage =
          typeof window !== 'undefined' && window.location.pathname.startsWith('/watch/');
        if (isAlreadyOnWatchPage) {
          e.preventDefault();
          primeGlobalWatchVideo(
            { ...video, id: safeId },
            { startTime: resumeTime, inPlace: true, replace }
          );
        } else if (
          isGlobalMiniplayerActive() &&
          typeof window !== 'undefined' &&
          window.innerWidth >= 768
        ) {
          e.preventDefault();
          primeGlobalWatchVideo({ ...video, id: safeId }, { startTime: resumeTime, inMiniplayer: true });
        } else {
          primeGlobalWatchVideo({ ...video, id: safeId }, { startTime: resumeTime });
        }
      }
    }
  };

  const renderCardLink = () => (
    <Link
      href={watchUrl}
      replace={replace}
      data-mini-handled="true"
      onClick={handlePrimeCardClick}
      aria-label={video.title}
      className="absolute inset-0 z-10 rounded-[inherit] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF7A00]"
    />
  );

  const versionCount = Number(video.version_count || 0);
  const versionBadges = Array.isArray(video.version_badges)
    ? video.version_badges
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            return String(item.badge || item.label || item.version_key || '').trim();
          }
          return '';
        })
        .filter(Boolean)
    : [];
  const hasMultiVersion = versionCount > 1 || versionBadges.length > 1;
  const resolvedVersionCount = Math.max(versionCount, versionBadges.length);
  const multiVersionLabel = `มี ${resolvedVersionCount} แบบให้เลือก`;

  // Lazy-extract YouTube-style hover tint only when user actually hovers or focuses a card (0 startup Canvas readbacks!)
  const ensureDominantColor = () => {
    if (showRestriction || dominantColor) return;
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      const color = extractDominantColor(imgRef.current);
      if (color) setDominantColor(color);
    }
  };

  // Pre-warm: ดึง source URL ล่วงหน้าเฉพาะตอนตั้งใจ hover หรือกดคลิกบนเดสก์ท็อป (ไม่ยิงตอนแตะเลื่อนฟีดบนมือถือ)
  const handlePreWarm = () => {
    ensureDominantColor();
    if (!enablePrewarm || !video?.id || preWarmedIds.has(video.id)) return;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const delayMs = !compact && feedPreviewMode === 'desktop' ? 900 : 250;
    hoverTimerRef.current = setTimeout(() => {
      preWarmedIds.add(video.id);
      prewarmVideoSourceClient(video.id, { immediate: false });
      if (video.source_type !== 'mp4') {
        preloadHlsModule().catch(() => {});
      }
    }, delayMs);
  };

  const cancelHoverPreview = useCallback(() => {
    isInsideThumbnailRef.current = false;
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    releaseActivePreview(previewOwnerId);
  }, [previewOwnerId]);

  const handlePreWarmImmediate = () => {
    cancelHoverPreview();
    if (!enablePrewarm || !video?.id) return;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    preWarmedIds.add(video.id);
    prewarmVideoSourceClient(video.id, { immediate: true });
    if (video.source_type !== 'mp4') {
      preloadHlsModule().catch(() => {});
    }
  };

  const handlePreWarmCancel = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    cancelHoverPreview();
  };

  const handleDelete = async () => {
    try {
      setIsDeleting(true);
      setDeleteError(null);
      const res = await fetch(`/api/videos/${video.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'ไม่สามารถลบวิดีโอได้');
      }
      invalidateClientVideoCache(video.id);
      setShowDeleteModal(false);
      onDelete?.(video.id);
    } catch (err) {
      console.error('Delete video error:', err);
      setDeleteError(err.message || 'เกิดข้อผิดพลาดในการลบ');
    } finally {
      setIsDeleting(false);
    }
  };

  const formatDuration = (sec) => {
    const total = Math.max(0, Math.round(Number(sec) || 0));
    if (!total) return '0:00';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const viewsShort = formatThaiViews(video.views_count);
  const relativeTime = formatThaiRelativeTime(video.created_at);
  const resBadge = formatResolutionBadge(video.resolution);
  const effectiveThumbnail = isMature
    ? (allow18Plus ? `/api/videos/${videoId}/poster` : posterReady ? currentPoster.url : null)
    : video.thumbnail_url || (video.id ? `/streams/stream_vid_${video.id}/poster.jpg` : null);
  const is4K = resBadge === '4K';
  const is2K = resBadge === '2K';

  const { isMusic, pos, progressPct } = useVideoWatchProgress(video);

  useEffect(() => {
    if (isMusic && video?.id) {
      try {
        localStorage.removeItem(`tubelock_pos_${video.id}`);
      } catch (_) { }
    }
  }, [isMusic, video?.id]);

  const safeId = video?.id && video?.id !== 'undefined' ? video.id : (video?.video_id && video?.video_id !== 'undefined' ? video.video_id : '');
  const canFeedPreview =
    feedPreviewMode !== 'off' &&
    !(feedPreviewMode === 'mobile' && (disableAutoPreview || isMobilePreviewBlocked)) &&
    !compact &&
    !disabledLink &&
    !showRestriction &&
    !showMenu &&
    !isMenuOpen &&
    !showDeleteModal &&
    !showPlaylistModal &&
    Boolean(safeId) &&
    Number(video?.duration || 0) > 1;
  const previewActive = canFeedPreview && isActivePreview;

  const handleCardPointerMove = useCallback(
    (event) => {
      if (!canFeedPreview || feedPreviewMode !== 'desktop') return;
      const thumbEl = thumbnailRef.current;
      if (!thumbEl) return;
      const rect = thumbEl.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;

      if (inside) {
        if (!isInsideThumbnailRef.current) {
          isInsideThumbnailRef.current = true;
          if (video.source_type !== 'mp4') {
            preloadHlsModule().catch(() => {});
          }
          if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
          previewTimerRef.current = setTimeout(() => {
            previewTimerRef.current = null;
            if (isInsideThumbnailRef.current) {
              claimActivePreview(previewOwnerId, 'desktop');
            }
          }, 150);
        }
      } else if (isInsideThumbnailRef.current) {
        cancelHoverPreview();
      }
    },
    [canFeedPreview, feedPreviewMode, cancelHoverPreview, previewOwnerId, video.source_type]
  );

  // Mobile scroll-stop auto-preview registration (YouTube mobile style)
  useEffect(() => {
    if (!canFeedPreview || feedPreviewMode !== 'mobile') return undefined;
    const thumbEl = thumbnailRef.current;
    if (!thumbEl) return undefined;
    return registerMobilePreviewTarget(previewOwnerId, thumbEl);
  }, [canFeedPreview, feedPreviewMode, previewOwnerId]);

  useEffect(() => {
    if (!canFeedPreview && isActivePreview) {
      cancelHoverPreview();
    }
  }, [canFeedPreview, isActivePreview, cancelHoverPreview]);

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    releaseActivePreview(previewOwnerId);
  }, [previewOwnerId]);
  const playlistVideoId = Number(safeId);
  const canSave = Number.isSafeInteger(playlistVideoId) && playlistVideoId > 0;
  const videoSlug = encodeVideoSlug(safeId, video?.category) || (safeId ? String(safeId) : '');
  const resumeTime = isMusic ? 0 : getVideoResumeTime(pos, video.duration);
  const watchUrl = href || (videoSlug ? `/watch/${videoSlug}${resumeTime ? `?t=${resumeTime}` : ''}` : '/');
  const effectiveProgressPct = progressPctOverride !== null ? progressPctOverride : progressPct;

  useEffect(() => {
    if (!playlistNotice) return;
    const timer = setTimeout(() => setPlaylistNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [playlistNotice]);

  const openLogin = () => {
    const { pathname, search } = window.location;
    router.push(`/login?from=${encodeURIComponent(pathname + search)}`);
  };

  const handleSaveToWatchLater = async () => {
    if (!canSave || isSaving) return;
    setShowMenu(false);
    if (!isLoggedIn) {
      openLogin();
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch('/api/playlists/WL/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: playlistVideoId }),
      });
      if (response.status === 401) {
        openLogin();
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error();
      setPlaylistNotice({ message: 'บันทึกไปยังดูภายหลังแล้ว', error: false });
    } catch {
      setPlaylistNotice({ message: 'บันทึกไปยังดูภายหลังไม่สำเร็จ', error: true });
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenPlaylistModal = () => {
    setShowMenu(false);
    if (isLoggedIn) setShowPlaylistModal(true);
    else openLogin();
  };

  const [isHiddenByFeedback, setIsHiddenByFeedback] = useState(false);

  const handleNotInterested = async () => {
    setShowMenu(false);
    if (!isLoggedIn) {
      openLogin();
      return;
    }
    if (!video?.id) return;
    setIsHiddenByFeedback(true);
    try {
      const res = await fetch(`/api/videos/${video.id}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'hide', feedbackType: 'not_interested' }),
      });
      if (!res.ok) setIsHiddenByFeedback(false);
    } catch {
      setIsHiddenByFeedback(false);
    }
  };

  const handleUndoNotInterested = async () => {
    if (!video?.id) return;
    setIsHiddenByFeedback(false);
    try {
      await fetch(`/api/videos/${video.id}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'undo' }),
      });
    } catch {
      // ignore
    }
  };

  const menuProps = {
    video,
    showMenu,
    setShowMenu,
    onOpenDeleteModal: () => setShowDeleteModal(true),
    canDelete: Boolean(onDelete),
    canEdit,
    onSaveToWatchLater: canSave ? handleSaveToWatchLater : undefined,
    onOpenPlaylistModal: canSave ? handleOpenPlaylistModal : undefined,
    onNotInterested: showNotInterested && !renderMenu && !extraMenuItems?.length && video?.id ? handleNotInterested : undefined,
    extraMenuItems,
    isSaving,
  };

  if (isHiddenByFeedback) {
    return (
      <div className="rounded-2xl bg-[#F4F0E8] dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 p-4 flex items-center justify-between gap-3 text-xs">
        <span className="text-[#606060] dark:text-[#AAAAAA]">ซ่อนวิดีโอนี้จากคำแนะนำแล้ว</span>
        <button
          type="button"
          onClick={handleUndoNotInterested}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white dark:bg-white/10 hover:bg-[#EFECE6] dark:hover:bg-white/15 text-[#FF7A00] font-bold transition cursor-pointer shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>เลิกทำ</span>
        </button>
      </div>
    );
  }

  const playlistOverlays = (
    <>
      {showPlaylistModal && (
        <SaveToPlaylistModal
          key={playlistVideoId}
          videoId={playlistVideoId}
          onClose={() => setShowPlaylistModal(false)}
        />
      )}
      {playlistNotice && createPortal(
        <div
          role={playlistNotice.error ? 'alert' : 'status'}
          className={`pointer-events-none fixed bottom-20 sm:bottom-6 left-1/2 z-[120] -translate-x-1/2 whitespace-nowrap rounded-full px-4 py-2.5 text-sm font-medium shadow-xl ${playlistNotice.error ? 'bg-rose-700 text-white' : 'bg-[#212529] text-white dark:bg-[#F1F1F1] dark:text-[#0F0F0F]'}`}
        >
          {playlistNotice.message}
        </div>,
        document.body,
      )}
    </>
  );

  // CSS variables กำหนดสี Hover แบบ YouTube (สีชัดลึกใน Dark Mode / พาสเทลใน Light Mode)
  const cardHoverStyle = dominantColor ? {
    '--hover-tint-dark': dominantColor.darkBg,
    '--hover-tint-light': dominantColor.lightBg,
  } : undefined;

  // ==========================================
  // 1. โหมด HALF (ปุ่ม 3 จุดอยู่มุมล่างขวา แสดงเฉพาะตอน Hover)
  // ==========================================
  if (half) {
    return (
      <div
        className="flex gap-3 group relative select-none items-stretch p-1.5 -m-1.5 rounded-xl yt-card-hover cursor-pointer"
        onMouseEnter={(e) => { handlePreWarm(); handleCardPointerMove(e); }}
        onMouseMove={handleCardPointerMove}
        onMouseLeave={handlePreWarmCancel}
        onMouseDown={handlePreWarmImmediate}
        onFocus={handlePreWarm}
        style={cardHoverStyle}
      >
        {renderCardLink()}
        {/* Thumbnail ฝั่งซ้าย */}
        <div
          ref={thumbnailRef}
          className={`relative isolate aspect-video w-[204px] xl:w-[290px] rounded-xl bg-zinc-900 overflow-hidden shrink-0 shadow-2xs group-hover:opacity-95 transition-opacity ${canRevealPoster ? 'z-20' : ''}`}
        >
          {effectiveThumbnail && !imgError ? (
            <BrowserMediaImage
              ref={imgRef}
              src={effectiveThumbnail}
              alt={video.title}
              crossOrigin="anonymous"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover transition-all duration-300"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-zinc-900 text-zinc-500">
              <Play className="w-6 h-6 fill-current opacity-60" />
            </div>
          )}

          <HoverVideoPreview
            active={previewActive}
            video={video}
            isMature={isMature}
            allow18Plus={allow18Plus}
            revealedManually={posterReady}
            fit="cover"
            compactBar
            onReadyChange={setPreviewPlaying}
          />

          {renderRestriction(true)}

          {video.duration > 0 && (
            <div className="absolute bottom-2.5 right-1.5 z-20 bg-black/80 text-white text-[11px] font-semibold px-1.5 py-0.5 rounded font-mono">
              {formatDuration(video.duration)}
            </div>
          )}

          {/* YouTube Watch Progress Bar */}
          {progressPct > 0 && (
            <div
              className={`absolute left-0 right-0 bottom-0 z-30 h-1 bg-black/40 overflow-hidden pointer-events-none transition-opacity duration-200 ${
                previewActive && previewPlaying ? 'opacity-0' : 'opacity-100'
              }`}
            >
              <div
                className="h-full bg-[#FF7A00]"
                style={{ width: `${progressPct}%`}}
              />
            </div>
          )}
        </div>

        {/* คอลัมน์ข้อมูลฝั่งขวา: relative เพื่อใช้วางปุ่มมุมล่างขวา */}
        <div className="flex-1 min-w-0 pr-8 py-0.5 flex flex-col justify-start relative">
          {/* 1. Title */}
          <h4 className="text-[#0F0F0F] dark:text-[#F1F1F1] text-[15px] font-semibold line-clamp-2 leading-[1.3] group-hover:text-black dark:group-hover:text-white transition-colors">
            {video.title}
          </h4>

          {/* 2. Channel info (อยู่ติดกับ Title) */}
          <div className="relative z-20 flex items-center gap-1.5 mt-1 cursor-default">
            {video.author_picture && (
              <BrowserMediaImage
                src={video.author_picture}
                alt={video.author_name || 'Channel'}
                className="w-4 h-4 rounded-full object-cover shrink-0 ring-1 ring-black/10 dark:ring-white/10"
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
              />
            )}
            <span className="text-[#606060] dark:text-[#AAAAAA] text-[12px] truncate font-medium">
              {video.author_name || 'DONUŤ'}
            </span>
          </div>

          {/* 3. ยอดวิว / เวลา (สไตล์ YouTube) */}
          <div className="flex items-center gap-1.5 text-[#606060] dark:text-[#AAAAAA] text-[12px] mt-1 truncate">
            {isMature && (
              <span className="font-semibold text-rose-500 bg-rose-500/10 dark:bg-rose-500/20 px-1.5 py-0.2 rounded text-[10px] border border-rose-500/30 shrink-0">
                18+
              </span>
            )}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Play className="w-3 h-3 stroke-[2] opacity-80" />
              <span>{viewsShort}</span>
            </span>
            {relativeTime && (
              <span className="whitespace-nowrap">{relativeTime}</span>
            )}
            {hasMultiVersion && (
              <>
                <span>•</span>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#FF7A00]/15 text-[#E06800] dark:text-[#FF9E40] font-bold text-[10px] shrink-0">
                  <Layers className="w-2.5 h-2.5" />
                  {multiVersionLabel}
                </span>
              </>
            )}
          </div>

          {/* 4. เฉพาะปุ่ม 3 จุด เมนู: ตรึงไว้ที่มุมล่างขวาสุด และแสดงเฉพาะตอน Hover ตัวการ์ด */}
          <div className="absolute right-0 bottom-0">
            <VideoMenu {...menuProps} variant="half" />
          </div>
        </div>

        {showDeleteModal && (
          <DeleteVideoModal
            isOpen={showDeleteModal}
            onClose={() => setShowDeleteModal(false)}
            onConfirm={handleDelete}
            isDeleting={isDeleting}
            deleteError={deleteError}
            videoTitle={video.title}
          />
        )}
        {playlistOverlays}
      </div>
    );
  }

  // ==========================================
  // 2. โหมด COMPACT (แบบเดิม กะทัดรัด)
  // ==========================================
  if (compact) {
    return (
      <div
        className={`flex gap-2.5 sm:gap-3 group relative select-none items-start p-1.5 ${className ? '' : '-m-1.5'} rounded-xl yt-card-hover ${disabledLink ? '' : 'cursor-pointer'} ${showMenu || isMenuOpen ? 'z-30' : ''} ${className}`}
        onMouseEnter={disabledLink ? undefined : handlePreWarm}
        onMouseLeave={disabledLink ? undefined : handlePreWarmCancel}
        onMouseDown={disabledLink ? undefined : handlePreWarmImmediate}
        onFocus={disabledLink ? undefined : handlePreWarm}
        style={cardHoverStyle}
      >
        {!disabledLink && renderCardLink()}
        <div
          className={`relative isolate aspect-video w-[144px] sm:w-[168px] rounded-xl bg-zinc-900 overflow-hidden shrink-0 shadow-2xs group-hover:opacity-95 transition-opacity ${canRevealPoster ? 'z-20' : ''}`}
        >
          {effectiveThumbnail && !imgError ? (
            <BrowserMediaImage
              ref={imgRef}
              src={effectiveThumbnail}
              alt={video.title}
              crossOrigin="anonymous"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover transition-all duration-300"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-zinc-900 text-zinc-500">
              <Play className="w-6 h-6 fill-current opacity-60" />
            </div>
          )}

          {renderRestriction(true)}

          {!disabledLink && video.duration > 0 && (
            <div className="absolute bottom-1 right-1 z-10 bg-black/80 text-white text-[11px] font-semibold px-1.5 py-0.5 rounded font-mono">
              {formatDuration(video.duration)}
            </div>
          )}

          {/* YouTube Watch Progress Bar */}
          {effectiveProgressPct > 0 && (
            <div className="absolute left-0 right-0 bottom-0 z-30 h-1 bg-black/40 overflow-hidden pointer-events-none">
              <div
                className="h-full bg-[#FF7A00]"
                style={{ width: `${effectiveProgressPct}%` }}
              />
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 pr-1 flex flex-col justify-start">
          <h4 className="text-[#0F0F0F] dark:text-[#F1F1F1] text-[14px] sm:text-[15px] font-semibold line-clamp-2 leading-[1.35] group-hover:text-black dark:group-hover:text-white transition-colors">
            {video.title}
          </h4>
          <div className="relative z-20 flex items-center gap-1.5 mt-1 cursor-default">
            {video.author_picture && (
              <BrowserMediaImage
                src={video.author_picture}
                alt={video.author_name || 'Channel'}
                className="w-4 h-4 rounded-full object-cover shrink-0 ring-1 ring-black/10 dark:ring-white/10"
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
              />
            )}
            {video.author_handle ? (
              <Link
                href={`/@${encodeURIComponent(video.author_handle)}`}
                onClick={(e) => e.stopPropagation()}
                className="text-[#606060] dark:text-[#AAAAAA] hover:text-[#212529] dark:hover:text-[#F1F1F1] text-[12px] truncate font-medium transition-colors"
              >
                {video.author_name || 'DONUŤ'}
              </Link>
            ) : (
              <span className="text-[#606060] dark:text-[#AAAAAA] text-[12px] truncate font-medium">
                {video.author_name || 'DONUŤ'}
              </span>
            )}
          </div>
          <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[#606060] dark:text-[#AAAAAA] text-[12px] mt-0.5">
            {isMature && (
              <span className="font-semibold text-rose-500 bg-rose-500/10 dark:bg-rose-500/20 px-1.5 py-0.2 rounded text-[10px] border border-rose-500/30 shrink-0">
                18+
              </span>
            )}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Play className="w-3 h-3 stroke-[2] opacity-80" />
              <span>{viewsShort}</span>
            </span>
            {relativeTime && (
              <span className="whitespace-nowrap">{relativeTime}</span>
            )}
            {hasMultiVersion && (
              <>
                <span>•</span>
                <span className="inline-flex items-center gap-0.5 text-[#E06800] dark:text-[#FF9E40] font-bold">
                  <Layers className="w-2.5 h-2.5" />
                  {multiVersionLabel}
                </span>
              </>
            )}
          </div>
          {statusBadge && <div className="mt-1">{statusBadge}</div>}
        </div>

        {(canSave || onDelete || canEdit || extraMenuItems?.length > 0) && (
          <VideoMenu {...menuProps} variant="compact" />
        )}

        {showDeleteModal && (
          <DeleteVideoModal
            isOpen={showDeleteModal}
            onClose={() => setShowDeleteModal(false)}
            onConfirm={handleDelete}
            isDeleting={isDeleting}
            deleteError={deleteError}
            videoTitle={video.title}
          />
        )}
        {playlistOverlays}
      </div>
    );
  }

  // ==========================================
  // 3. โหมดปกติ (Card Grid)
  // ==========================================
  return (
    <div
      className={`flex flex-col self-start group relative select-none rounded-2xl p-2 yt-card-hover cursor-pointer ${isMenuOpen ? 'z-30' : ''}`}
      onMouseEnter={(e) => { handlePreWarm(); handleCardPointerMove(e); }}
      onMouseMove={handleCardPointerMove}
      onMouseLeave={handlePreWarmCancel}
      onMouseDown={handlePreWarmImmediate}
      onFocus={handlePreWarm}
      style={cardHoverStyle}
    >
      {renderCardLink()}
      <div
        ref={thumbnailRef}
        className={`relative isolate aspect-video w-full rounded-2xl bg-[#1E1B18] overflow-hidden border border-[#EFECE6] dark:border-white/10 shadow-xs ${canRevealPoster ? 'z-20' : ''}`}
      >
        {effectiveThumbnail && !imgError ? (
          <>
            <BrowserMediaImage
              src={effectiveThumbnail}
              alt=""
              aria-hidden="true"
              crossOrigin="anonymous"
              onError={() => setImgError(true)}
              className="absolute inset-0 w-full h-full object-cover select-none pointer-events-none blur-sm scale-110 opacity-30"
              loading="lazy"
              decoding="async"
            />
            <BrowserMediaImage
              ref={imgRef}
              src={effectiveThumbnail}
              alt={video.title}
              crossOrigin="anonymous"
              onError={() => setImgError(true)}
              className="relative z-10 w-full h-full object-contain drop-shadow-sm transition-all duration-300"
              loading="lazy"
              decoding="async"
            />
          </>
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-[#151413]">
            <Play className="w-8 h-8 text-[#C4BEB4] stroke-[1.5]" />
          </div>
        )}

        <HoverVideoPreview
          active={previewActive}
          video={video}
          isMature={isMature}
          allow18Plus={allow18Plus}
          revealedManually={posterReady}
          fit="contain"
          onReadyChange={setPreviewPlaying}
        />

        {renderRestriction()}
        {thumbnailOverlay}

        {/* Badges */}
        {/* <div className="absolute top-2.5 left-2.5 z-10 flex gap-1 items-center">
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-md border backdrop-blur-md uppercase tracking-wide ${is4K
              ? 'bg-[#FF7A00] text-white border-[#FF7A00] shadow-xs'
              : is2K
                ? 'bg-amber-500/90 text-white border-amber-400/50'
                : 'bg-black/75 text-white border-white/10 font-semibold'
              }`}
          >
            {resBadge}
          </span>
          {Number(video.fps) > 0 && (
            <span className="bg-black/75 backdrop-blur-md text-zinc-200 text-[10px] font-medium px-1.5 py-0.5 rounded-md border border-white/10 font-mono">
              {Number(video.fps).toFixed(0)} fps
            </span>
          )}
        </div> */}

        {hasMultiVersion && (
          <div className="absolute bottom-3.5 left-2.5 z-20 pointer-events-none bg-black/65 backdrop-blur-sm text-white text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1 border border-white/15">
            <Layers className="w-3 h-3 text-[#FF9E40]" />
            <span>{multiVersionLabel}</span>
          </div>
        )}

        {video.duration > 0 && (
          <div className="absolute bottom-3.5 right-2.5 z-20 bg-black/35 text-white text-[11px] font-semibold px-2 py-0.5 rounded-md flex items-center gap-1 font-mono">
            {/* <Clock className="w-3 h-3 stroke-[2]" /> */}
            {formatDuration(video.duration)}
          </div>
        )}

        {/* YouTube Watch Progress Bar */}
        {effectiveProgressPct > 0 && (
          <div
            className={`absolute left-0 right-0 bottom-0 z-30 h-1 bg-black/40 overflow-hidden pointer-events-none transition-opacity duration-200 ${
              previewActive && previewPlaying ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <div
              className="h-full bg-[#FF7A00]"
              style={{ width: `${effectiveProgressPct}%`}}
            />
          </div>
        )}
      </div>

      <div className="flex items-start gap-3 pt-3 px-0.5">
        <div className="relative z-20 shrink-0 mt-0.5">
          {video.author_handle ? (
            <Link href={`/@${encodeURIComponent(video.author_handle)}`} onClick={(e) => e.stopPropagation()}>
              {video.author_picture ? (
                <BrowserMediaImage
                  src={video.author_picture}
                  alt={video.author_name || 'Channel'}
                  className="w-9 h-9 rounded-full object-cover shadow-xs ring-1 ring-black/10 dark:ring-white/10"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-[#FFF4EB] dark:bg-[#FF7A00]/15 border border-[#FF7A00]/20 flex items-center justify-center shadow-xs">
                  <span className="font-bold text-xs text-[#FF7A00]">
                    {(video.author_name || 'D').charAt(0).toUpperCase()}
                  </span>
                </div>
              )}
            </Link>
          ) : video.author_picture ? (
            <BrowserMediaImage
              src={video.author_picture}
              alt={video.author_name || 'Channel'}
              className="w-9 h-9 rounded-full object-cover shadow-xs ring-1 ring-black/10 dark:ring-white/10"
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-[#FFF4EB] dark:bg-[#FF7A00]/15 border border-[#FF7A00]/20 flex items-center justify-center shadow-xs">
              <span className="font-bold text-xs text-[#FF7A00]">
                {(video.author_name || 'D').charAt(0).toUpperCase()}
              </span>
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 pr-1">
          <h3 className="text-sm font-bold text-[#212529] dark:text-[#F1F1F1] line-clamp-2 leading-snug transition-colors">
            {video.title}
          </h3>

          {renderMeta ? (
            renderMeta()
          ) : (
            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[12px] text-[#8C857B] dark:text-[#AAAAAA] mt-1 leading-snug">
              {video.author_handle ? (
                <Link
                  href={`/@${encodeURIComponent(video.author_handle)}`}
                  onClick={(e) => e.stopPropagation()}
                  className="relative z-20 truncate font-medium hover:text-[#212529] dark:hover:text-[#F1F1F1] transition-colors max-w-[140px]"
                >
                  {video.author_name || 'DONUŤ'}
                </Link>
              ) : (
                <span className="relative z-20 truncate font-medium cursor-default max-w-[140px]">
                  {video.author_name || 'DONUŤ'}
                </span>
              )}
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <Play className="w-3 h-3 stroke-[2] opacity-80" />
                <span>{viewsShort}</span>
              </span>
              {relativeTime && (
                <span className="whitespace-nowrap">{relativeTime}</span>
              )}
              {isMature && (
                <span className="font-semibold text-rose-500 bg-rose-500/10 dark:bg-rose-500/20 px-1.5 py-0.2 rounded text-[10px] border border-rose-500/30 shrink-0">
                  18+
                </span>
              )}
            </div>
          )}
        </div>

        {renderMenu ? (
          renderMenu()
        ) : (
          <VideoMenu {...menuProps} variant="grid" />
        )}
      </div>

      {!renderMenu && showDeleteModal && (
        <DeleteVideoModal
          isOpen={showDeleteModal}
          onClose={() => setShowDeleteModal(false)}
          onConfirm={handleDelete}
          isDeleting={isDeleting}
          deleteError={deleteError}
          videoTitle={video.title}
        />
      )}
      {playlistOverlays}
    </div>
  );
}

export default memo(VideoCard);

// ==========================================
// Sub-component: VideoMenu
// ==========================================
function VideoMenu({
  video,
  variant = 'compact', // 'half' | 'compact' | 'grid'
  showMenu,
  setShowMenu,
  onOpenDeleteModal,
  canDelete = false,
  canEdit = false,
  onSaveToWatchLater,
  onOpenPlaylistModal,
  onNotInterested,
  extraMenuItems = null,
  isSaving,
}) {
  const triggerRef = useRef(null);
  const [openUpward, setOpenUpward] = useState(false);
  const isHalf = variant === 'half';
  const safeId = video?.id && video?.id !== 'undefined' ? video.id : (video?.video_id && video?.video_id !== 'undefined' ? video.video_id : '');
  const slug = encodeVideoSlug(safeId, video?.category) || (safeId ? String(safeId) : '');
  const playlistItemClass = isHalf
    ? 'px-4 py-2.5 gap-3.5'
    : 'px-2.5 py-2 gap-2 rounded-lg text-[#606060] dark:text-zinc-300';
  const playlistIconClass = isHalf
    ? 'w-5 h-5 shrink-0 text-[#606060] dark:text-zinc-300 stroke-[1.8]'
    : 'w-3.5 h-3.5 shrink-0 text-[#77716A] dark:text-zinc-400';
  const playlistActions = onSaveToWatchLater && (
    <>
      <button
        type="button"
        className={`w-full text-left flex items-center transition-colors hover:bg-[#F5F2EB] dark:hover:bg-white/10 cursor-pointer disabled:opacity-50 disabled:cursor-wait ${playlistItemClass}`}
        onClick={onSaveToWatchLater}
        disabled={isSaving}
      >
        <Clock className={playlistIconClass} />
        <span>บันทึกไปยังดูภายหลัง</span>
      </button>
      <button
        type="button"
        className={`w-full text-left flex items-center transition-colors hover:bg-[#F5F2EB] dark:hover:bg-white/10 cursor-pointer disabled:opacity-50 disabled:cursor-wait ${playlistItemClass}`}
        onClick={onOpenPlaylistModal}
        disabled={isSaving}
      >
        <Bookmark className={playlistIconClass} />
        <span>บันทึกไปยังเพลย์ลิสต์</span>
      </button>
    </>
  );

  return (
    <div className="relative shrink-0">
      {/* ซ่อนปุ่มไว้เป็นค่าเริ่มต้น และแสดงเมื่อนำเมาส์มาวางบน Card (group-hover:opacity-100) */}
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (!showMenu && triggerRef.current && typeof window !== 'undefined') {
            const rect = triggerRef.current.getBoundingClientRect();
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            setOpenUpward(spaceBelow < 310 && spaceAbove > spaceBelow);
          }
          setShowMenu(!showMenu);
        }}
        aria-expanded={showMenu}
        className={`relative z-20 p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-[#F5F2EB] dark:hover:bg-white/10 text-[#8C857B] dark:text-[#AAAAAA] hover:text-[#212529] dark:hover:text-[#F1F1F1] transition-all cursor-pointer ${showMenu ? 'opacity-100 bg-black/10 dark:bg-white/10' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
        title="ตัวเลือกเพิ่มเติม"
      >
        <MoreVertical className={variant === 'compact' ? 'w-4 h-4' : 'w-6 h-6'} />
      </button>

      {showMenu && (
        <>
          {/* Backdrop ดักคลิกนอกเมนูเพื่อปิด */}
          <div
            className="fixed inset-0 z-40 cursor-default"
            onClick={(e) => {
              e.stopPropagation();
              setShowMenu(false);
            }}
          />

          {/* ------------------------------------------------------------- */}
          {/* 1. เมนู HALF (ลอยจากมุมล่าง ขนาดใหญ่ สไตล์ YouTube)            */}
          {/* ------------------------------------------------------------- */}
          {isHalf ? (
            <div
              className="absolute right-0 bottom-full mb-2 z-50 w-64 bg-white text-[#212529] dark:bg-[#282828] dark:text-[#F1F1F1] rounded-2xl shadow-2xl border border-[#EFECE6] dark:border-white/10 py-2 flex flex-col text-[14px] backdrop-blur-md animate-in fade-in zoom-in-95 duration-100 cursor-default select-none"
              onClick={(e) => e.stopPropagation()}
            >
              <Link
                href={`/watch/${slug}`}
                className="w-full px-4 py-2.5 hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-3.5 transition-colors"
                onClick={() => setShowMenu(false)}
              >
                <Play className="w-5 h-5 text-[#606060] dark:text-zinc-300 stroke-[1.8]" />
                <span>เล่นวิดีโอ</span>
              </Link>

              <button
                type="button"
                className="w-full text-left px-4 py-2.5 hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-3.5 transition-colors cursor-pointer"
                onClick={() => setShowMenu(false)}
              >
                <ListPlus className="w-5 h-5 text-[#606060] dark:text-zinc-300 stroke-[1.8]" />
                <span>เพิ่มลงในคิว</span>
              </button>

              {playlistActions}

              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(`${window.location.origin}/watch/${slug}`);
                  setShowMenu(false);
                }}
                className="w-full text-left px-4 py-2.5 hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-3.5 transition-colors cursor-pointer"
              >
                <Share2 className="w-5 h-5 text-[#606060] dark:text-zinc-300 stroke-[1.8]" />
                <span>แชร์ / คัดลอกลิงก์</span>
              </button>

              {onNotInterested && (
                <button
                  type="button"
                  onClick={onNotInterested}
                  className="w-full text-left px-4 py-2.5 hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-3.5 transition-colors cursor-pointer"
                >
                  <EyeOff className="w-5 h-5 text-[#606060] dark:text-zinc-300 stroke-[1.8]" />
                  <span>ไม่สนใจ</span>
                </button>
              )}

              {canEdit && safeId && (
                <Link
                  href={`/videos/${safeId}/edit`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMenu(false);
                  }}
                  className="w-full text-left px-4 py-2.5 hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-3.5 transition-colors cursor-pointer"
                >
                  <Pencil className="w-5 h-5 text-[#FF7A00] stroke-[1.8]" />
                  <span>แก้ไขวิดีโอ</span>
                </Link>
              )}

              {canDelete && (
                <>
                  <div className="h-px bg-[#EFECE6] dark:bg-white/10 my-1.5" />
                  <button
                    type="button"
                    onClick={() => {
                      setShowMenu(false);
                      onOpenDeleteModal();
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-rose-50 dark:hover:bg-rose-500/15 text-rose-700 dark:text-rose-400 flex items-center gap-3.5 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-5 h-5 text-rose-700 dark:text-rose-400 stroke-[1.8]" />
                    <span>ลบวิดีโอ</span>
                  </button>
                </>
              )}
            </div>
          ) : (
            /* ------------------------------------------------------------- */
            /* 2. เมนู COMPACT / GRID (เมนูกะทัดรัดแบบเดิม)                     */
            /* ------------------------------------------------------------- */
            <div
              className={`absolute right-0 ${openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1'} z-50 w-48 bg-white text-[#212529] dark:bg-[#1c1c1c] dark:text-[#F1F1F1] rounded-xl border border-[#EFECE6] dark:border-white/10 shadow-2xl p-1.5 flex flex-col gap-0.5 text-xs animate-in fade-in zoom-in-95 duration-100 cursor-default select-none`}
              onClick={(e) => e.stopPropagation()}
            >
              <Link
                href={`/watch/${slug}`}
                className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-2 text-[#212529] dark:text-zinc-200 transition-colors"
                onClick={() => setShowMenu(false)}
              >
                <Play className="w-3.5 h-3.5 text-[#FF7A00]" />
                <span>เล่นวิดีโอ</span>
              </Link>

              {playlistActions}

              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(`${window.location.origin}/watch/${slug}`);
                  setShowMenu(false);
                }}
                className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-2 text-[#606060] dark:text-zinc-300 transition-colors cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[#77716A] dark:text-zinc-400" />
                <span>คัดลอกลิงก์</span>
              </button>

              {onNotInterested && (
                <button
                  type="button"
                  onClick={onNotInterested}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-2 text-[#606060] dark:text-zinc-300 transition-colors cursor-pointer"
                >
                  <EyeOff className="w-3.5 h-3.5 text-[#77716A] dark:text-zinc-400" />
                  <span>ไม่สนใจ</span>
                </button>
              )}

              {canEdit && safeId && (
                <Link
                  href={`/videos/${safeId}/edit`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[#F5F2EB] dark:hover:bg-white/10 flex items-center gap-2 text-[#606060] dark:text-zinc-300 transition-colors cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-[#FF7A00]" />
                  <span>แก้ไขวิดีโอ</span>
                </Link>
              )}

              {Array.isArray(extraMenuItems) && extraMenuItems.length > 0 && (
                <>
                  <div className="h-px bg-[#EFECE6] dark:bg-white/10 my-0.5" />
                  {extraMenuItems.map((item) => {
                    const ItemIcon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        disabled={item.disabled}
                        onClick={() => {
                          setShowMenu(false);
                          item.onClick?.();
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                          item.danger
                            ? 'hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-400'
                            : 'hover:bg-[#F5F2EB] dark:hover:bg-white/10 text-[#606060] dark:text-zinc-300'
                        }`}
                      >
                        {ItemIcon && (
                          <ItemIcon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              item.danger ? 'text-rose-500' : 'text-[#77716A] dark:text-zinc-400'
                            }`}
                          />
                        )}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </>
              )}

              {canDelete && (
                <>
                  <div className="h-px bg-[#EFECE6] dark:bg-white/10 my-0.5" />
                  <button
                    type="button"
                    onClick={() => {
                      setShowMenu(false);
                      onOpenDeleteModal();
                    }}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-400 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                    <span>ลบวิดีโอ</span>
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
