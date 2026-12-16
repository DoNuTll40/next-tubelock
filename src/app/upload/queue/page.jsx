'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  Activity, Plus, RefreshCw, CheckCircle2, Play,
  RotateCcw, Trash2, Clock, Pencil, ExternalLink, AlertCircle,
} from 'lucide-react';
import { AnimatedTabs, AnimatedTabPanel } from '@/components/ui/AnimatedTabs';
import DeleteVideoModal from '@/components/DeleteVideoModal';
import { encodeUploadId, encodeVideoSlug } from '@/lib/videoUtils';

const ACTIVE_STATUSES = new Set(['UPLOADING', 'QUEUED', 'PROCESSING', 'TRANSCODING']);

const STATUS_META = {
  UPLOADING: {
    label: 'กำลังอัปโหลด',
    dot: 'bg-sky-500',
    badge: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  },
  QUEUED: {
    label: 'รอคิว',
    dot: 'bg-amber-500',
    badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  PROCESSING: {
    label: 'กำลังประมวลผล',
    dot: 'bg-[#FF7A00]',
    badge: 'bg-[#FF7A00]/12 text-[#C55700] dark:text-[#FF963D]',
  },
  TRANSCODING: {
    label: 'กำลังแปลงไฟล์',
    dot: 'bg-[#FF7A00]',
    badge: 'bg-[#FF7A00]/12 text-[#C55700] dark:text-[#FF963D]',
  },
  READY: {
    label: 'พร้อมรับชม',
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  FAILED: {
    label: 'ล้มเหลว',
    dot: 'bg-rose-500',
    badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  },
};

function formatDisplayFileName(rawFileName) {
  if (!rawFileName) return '';
  return String(rawFileName).replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i, '');
}

const primaryButtonClass =
  'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full brand-action px-4 py-2.5 text-xs font-bold shadow-xs transition active:scale-95 sm:text-sm';

const secondaryButtonClass =
  'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[#E5DFD5] dark:border-white/12 bg-white dark:bg-[#181818] hover:bg-[#F4F0E8] dark:hover:bg-white/10 px-3.5 py-2 text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] transition';

export default function UploadQueuePage() {
  const [queueItems, setQueueItems] = useState([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retryingId, setRetryingId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  const loadQueue = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/videos/queue');
      if (!res.ok) {
        throw new Error(`โหลดข้อมูลคิวไม่สำเร็จ (${res.status})`);
      }
      const data = await res.json();
      setQueueItems(data.queue || []);
      setLoadError('');
    } catch (err) {
      console.warn('Load queue error:', err);
      setLoadError(err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อดึงรายการคิวได้');
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, []);

  const hasActiveQueueItems = queueItems.some((item) => ACTIVE_STATUSES.has(item.status));

  useEffect(() => {
    const timer = setTimeout(() => {
      loadQueue();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadQueue]);

  useEffect(() => {
    if (!hasActiveQueueItems) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadQueue();
    }, 5000);
    const onVisibility = () => {
      if (!document.hidden) loadQueue();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hasActiveQueueItems, loadQueue]);

  const handleRetry = async (vidId, rFileName, vidTitle) => {
    setRetryingId(vidId);
    try {
      const res = await fetch('/api/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: vidId,
          rawFileName: rFileName,
          title: vidTitle,
        }),
      });
      if (res.ok) {
        loadQueue();
      }
    } catch (err) {
      console.error('Retry error:', err);
    } finally {
      setRetryingId(null);
    }
  };

  const openDeleteSingle = (id, itemTitle) => {
    setDeleteError(null);
    setDeleteTarget({
      mode: 'single',
      id,
      title: itemTitle || `#${id}`,
    });
  };

  const openClearAllFailed = () => {
    const failedItems = queueItems.filter((i) => i.status === 'FAILED');
    if (failedItems.length === 0) return;
    setDeleteError(null);
    setDeleteTarget({
      mode: 'failed',
      items: failedItems,
      title: `คิวที่ล้มเหลวทั้งหมด (${failedItems.length} รายการ)`,
    });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      if (deleteTarget.mode === 'single') {
        const res = await fetch(`/api/videos/${deleteTarget.id}`, { method: 'DELETE' });
        if (!res.ok) {
          throw new Error(`ลบคิวไม่สำเร็จ (${res.status})`);
        }
        setQueueItems((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      } else {
        for (const item of deleteTarget.items) {
          const res = await fetch(`/api/videos/${item.id}`, { method: 'DELETE' });
          if (!res.ok) {
            throw new Error(`ลบคิว #${item.id} ไม่สำเร็จ (${res.status})`);
          }
        }
        setQueueItems((prev) => prev.filter((item) => item.status !== 'FAILED'));
      }
      setDeleteTarget(null);
      loadQueue();
    } catch (err) {
      console.error('Delete queue error:', err);
      setDeleteError(err?.message || 'เกิดข้อผิดพลาดในการลบคิว');
    } finally {
      setIsDeleting(false);
    }
  };

  const counts = useMemo(() => {
    let active = 0;
    let ready = 0;
    let failed = 0;
    for (const item of queueItems) {
      if (item.status === 'READY') ready += 1;
      else if (item.status === 'FAILED') failed += 1;
      else active += 1;
    }
    return { all: queueItems.length, active, ready, failed };
  }, [queueItems]);

  const filterTabs = useMemo(
    () => [
      { id: 'all', label: 'ทั้งหมด', badge: counts.all },
      { id: 'active', label: 'กำลังทำงาน', badge: counts.active || undefined },
      { id: 'ready', label: 'พร้อมรับชม', badge: counts.ready || undefined },
      { id: 'failed', label: 'ล้มเหลว', badge: counts.failed || undefined },
    ],
    [counts]
  );

  const visibleItems = useMemo(() => {
    if (filter === 'all') return queueItems;
    if (filter === 'active') return queueItems.filter((item) => item.status !== 'READY' && item.status !== 'FAILED');
    if (filter === 'ready') return queueItems.filter((item) => item.status === 'READY');
    return queueItems.filter((item) => item.status === 'FAILED');
  }, [queueItems, filter]);

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-5 pb-12 sm:px-6 sm:py-7 lg:px-8">
      {/* Header matching TubeLock Playlists / Library */}
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#212529] sm:text-2xl dark:text-[#F1F1F1]">
            คิวแปลงไฟล์
          </h1>
          <p className="mt-0.5 text-xs text-[#6C655D] dark:text-[#AAAAAA]">
            {hasLoaded
              ? `${queueItems.length} รายการ${counts.active > 0 ? ` · กำลังทำงาน ${counts.active}` : ''}`
              : 'กำลังโหลดรายการ...'}
          </p>
        </div>

        <Link href="/upload" className={primaryButtonClass}>
          <Plus className="size-4" aria-hidden="true" />
          <span>อัปโหลดวิดีโอ</span>
        </Link>
      </header>

      <Link href="/upload/queue/dashboard" className={secondaryButtonClass + ' mt-4'}>
        <Activity className="size-4 text-[#FF7A00]" aria-hidden="true" />
        ดูสถานะการหั่นและเวลาที่เหลือ
      </Link>

      {/* Filter & Utility Row */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <AnimatedTabs
          id="queue-filter"
          label="กรองรายการคิวแปลงไฟล์"
          tabs={filterTabs}
          value={filter}
          onChange={setFilter}
          behavior="filter"
          variant="pill"
          className="max-w-full py-1"
        />

        <div className="flex items-center gap-2">
          {counts.failed > 0 && (
            <button
              type="button"
              onClick={openClearAllFailed}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-rose-500/25 bg-rose-500/10 hover:bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>ล้างที่ล้มเหลว ({counts.failed})</span>
            </button>
          )}

          <button
            type="button"
            onClick={loadQueue}
            disabled={loading}
            className={secondaryButtonClass}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#FF7A00]' : 'text-[#6C655D] dark:text-[#AAAAAA]'}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* Error State */}
      {loadError && (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/25 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={loadQueue}
            className="font-semibold underline cursor-pointer"
          >
            ลองใหม่
          </button>
        </div>
      )}

      {/* Content */}
      <AnimatedTabPanel value={filter} behavior="filter" className="mt-5">
        {!hasLoaded ? (
          <div className="divide-y divide-[#EFECE6] dark:divide-white/[0.08] rounded-2xl border border-[#EFECE6] dark:border-white/10 bg-white dark:bg-[#141414]">
            {[0, 1].map((idx) => (
              <div key={idx} className="p-4 sm:p-5 space-y-3 animate-pulse">
                <div className="flex items-center justify-between gap-4">
                  <div className="space-y-2 flex-1">
                    <div className="h-4 w-48 rounded bg-[#EFECE6] dark:bg-white/10" />
                    <div className="h-3 w-64 rounded bg-[#F4F0E8] dark:bg-white/[0.06]" />
                  </div>
                  <div className="h-8 w-28 rounded-full bg-[#F4F0E8] dark:bg-white/[0.06]" />
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#F4F0E8] dark:bg-white/[0.06]" />
              </div>
            ))}
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#EFECE6] dark:border-white/10 bg-white dark:bg-[#141414] px-6 py-16 text-center">
            <CheckCircle2 className="w-9 h-9 text-[#8C857B] dark:text-[#7E7E7E] stroke-[1.5] mb-3" />
            <h2 className="text-sm sm:text-base font-bold text-[#212529] dark:text-[#F1F1F1]">
              {queueItems.length === 0 ? 'ไม่มีคิวงานในขณะนี้' : 'ไม่มีรายการในหมวดนี้'}
            </h2>
            <p className="mt-1 max-w-sm text-xs text-[#6C655D] dark:text-[#AAAAAA]">
              {queueItems.length === 0
                ? 'วิดีโอทั้งหมดประมวลผลเรียบร้อยแล้ว สามารถเริ่มอัปโหลดคลิปใหม่ได้ทันที'
                : 'ลองสลับแท็บด้านบนเพื่อดูรายการสถานะอื่น'}
            </p>
            {queueItems.length === 0 && (
              <Link href="/upload" className={`${primaryButtonClass} mt-5`}>
                <Plus className="size-4" aria-hidden="true" />
                <span>อัปโหลดวิดีโอ</span>
              </Link>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#EFECE6] dark:divide-white/[0.08] rounded-2xl border border-[#EFECE6] dark:border-white/10 bg-white dark:bg-[#141414] overflow-hidden">
            {visibleItems.map((item) => {
              const isReady = item.status === 'READY';
              const isFailed = item.status === 'FAILED';
              const isProcessing = item.status === 'PROCESSING' || item.status === 'TRANSCODING';
              const meta = STATUS_META[item.status] || {
                label: item.status || 'กำลังดำเนินการ',
                dot: 'bg-[#8C857B]',
                badge: 'bg-black/5 dark:bg-white/10 text-[#6C655D] dark:text-[#CCCCCC]',
              };
              const displayFile = formatDisplayFileName(item.rawFileName);
              const progress = Math.max(0, Math.min(100, Number(item.transcodeProgress) || 0));

              return (
                <div
                  key={item.id}
                  className="p-4 sm:p-5 flex flex-col gap-3 transition-colors hover:bg-[#FBF9F5] dark:hover:bg-white/[0.02]"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="text-sm sm:text-[15px] font-bold text-[#212529] dark:text-[#F1F1F1] truncate max-w-full">
                          {item.title || `วิดีโอ #${item.id}`}
                        </span>
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0 ${meta.badge}`}>
                          <span className={`size-1.5 rounded-full ${meta.dot} ${isProcessing ? 'animate-pulse' : ''}`} />
                          {meta.label}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-2 text-xs text-[#6C655D] dark:text-[#8E8E8E] min-w-0">
                        <span className="font-mono shrink-0">#{item.id}</span>
                        {displayFile && (
                          <>
                            <span>·</span>
                            <span className="truncate">{displayFile}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                      <Link
                        href={`/upload?upload_id=${encodeUploadId(item.id)}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#E5DFD5] dark:border-white/12 px-3 py-1.5 text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] hover:bg-[#F4F0E8] dark:hover:bg-white/10 transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-[#6C655D] dark:text-[#AAAAAA]" />
                        <span>เปิดงาน</span>
                      </Link>

                      <Link
                        href={`/videos/${item.id}/edit`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#E5DFD5] dark:border-white/12 px-3 py-1.5 text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] hover:bg-[#F4F0E8] dark:hover:bg-white/10 transition"
                      >
                        <Pencil className="w-3.5 h-3.5 text-[#6C655D] dark:text-[#AAAAAA]" />
                        <span>แก้ไข</span>
                      </Link>

                      {isReady && (
                        <Link
                          href={`/watch/${encodeVideoSlug(item.id, item.category) || item.id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white transition"
                        >
                          <Play className="w-3.5 h-3.5 fill-white" />
                          <span>เปิดดู</span>
                        </Link>
                      )}

                      {isFailed && (
                        <button
                          type="button"
                          disabled={retryingId === item.id}
                          onClick={() => handleRetry(item.id, item.rawFileName, item.title)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full brand-action px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-50"
                        >
                          <RotateCcw className={`w-3.5 h-3.5 ${retryingId === item.id ? 'animate-spin' : ''}`} />
                          <span>ลองใหม่</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openDeleteSingle(item.id, item.title)}
                        aria-label={`ลบคิว ${item.title || '#' + item.id}`}
                        title="ยกเลิกและลบคิวนี้"
                        className="inline-flex cursor-pointer items-center justify-center rounded-full p-2 text-[#6C655D] dark:text-[#8E8E8E] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Slim Progress Track + Stage Detail */}
                  <div className="space-y-1.5">
                    <div
                      role="progressbar"
                      aria-valuenow={progress}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFECE6] dark:bg-white/[0.08]"
                    >
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          isFailed
                            ? 'bg-rose-500'
                            : isReady
                            ? 'bg-emerald-500'
                            : 'bg-[#FF7A00]'
                        }`}
                        style={{ width: `${progress}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3 text-xs text-[#6C655D] dark:text-[#8E8E8E]">
                      <span className="flex items-center gap-1.5 min-w-0 truncate">
                        {isProcessing && <Clock className="w-3.5 h-3.5 text-[#FF7A00] shrink-0 animate-pulse" />}
                        <span className="truncate">{item.stageDetail || 'กำลังดำเนินการ...'}</span>
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-[#212529] dark:text-[#E5E5E5] shrink-0">
                        {progress}%
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AnimatedTabPanel>

      <DeleteVideoModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          if (!isDeleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        onConfirm={handleConfirmDelete}
        isDeleting={isDeleting}
        deleteError={deleteError}
        videoTitle={deleteTarget?.title || ''}
      />
    </div>
  );
}
