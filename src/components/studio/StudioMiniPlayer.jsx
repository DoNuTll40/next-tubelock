'use client';

import { useState, useEffect, useRef, useMemo, useImperativeHandle } from 'react';
import { Play, Loader2, X, AlertCircle } from 'lucide-react';
import MiniVideoPlayer from '@/components/MiniVideoPlayer';
import {
  fetchVideoSourceClient,
  resolveClientPlaybackSource,
} from '@/lib/playbackResolver';

function formatClock(sec = 0) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function revokePreviewUrls(urls) {
  for (const url of urls || []) URL.revokeObjectURL(url);
}

/**
 * Compact YouTube Studio-style preview player in the right sidebar of /videos/[id]/edit.
 */
export default function StudioMiniPlayer({
  videoId,
  posterUrl = '',
  title = '',
  duration = 0,
  status = 'READY',
  subtitleTracks = [],
  timelineRef = null,
  onTimelineChange,
  onTimelineQuality,
  onMonitorToggle,
  timelineTrack = null,
  expanded = false,
}) {
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [streamUrl, setStreamUrl] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [initialVolume, setInitialVolume] = useState(0.8);
  const sourceRef = useRef(null);
  const playbackRef = useRef(null);
  const pendingRef = useRef(null);
  const lastSampleRef = useRef(null);
  const notifyQuality = timelineRef ? onTimelineQuality : undefined;
  const notify = timelineRef ? (sample) => {
    lastSampleRef.current = {
      volume: lastSampleRef.current?.volume ?? initialVolume,
      muted: lastSampleRef.current?.muted ?? (initialVolume === 0),
      ...sample,
    };
    onTimelineChange?.(lastSampleRef.current);
  } : undefined;
  const durationMs = Math.max(0, Math.round(Number(duration) * 1000) || 0);

  const releasePreview = () => {
    revokePreviewUrls(sourceRef.current?.blobUrls);
    sourceRef.current = null;
    pendingRef.current = null;
    lastSampleRef.current = null;
  };

  useEffect(() => releasePreview, [videoId]);

  const handleStopPreview = () => {
    releasePreview();
    notifyQuality?.({ levels: [], selected: -1, current: -1, width: 0, height: 0 });
    setStreamUrl('');
    setIsPreviewing(false);
    setIsLoading(false);
    setPreviewError('');
    notify?.({ currentMs: 0, isPlaying: false, isLoading: false, durationMs });
  };

  const handlePreviewError = (message) => {
    releasePreview();
    notifyQuality?.({ levels: [], selected: -1, current: -1, width: 0, height: 0 });
    setStreamUrl('');
    setIsLoading(false);
    setPreviewError(message || 'โหลดตัวอย่างวิดีโอไม่สำเร็จ');
    notify?.({ currentMs: 0, isPlaying: false, isLoading: false, durationMs });
  };

  const loadPreview = async () => {
    const request = {};
    sourceRef.current = request;
    setPreviewError('');
    setIsLoading(true);
    setIsPreviewing(true);
    setStreamUrl('');

    try {
      let sourceData = await fetchVideoSourceClient(videoId, {
        forceFresh: true,
        showAdultPreviews: true,
      });
      if (sourceRef.current !== request) return;
      let resolved;
      try {
        resolved = await resolveClientPlaybackSource(sourceData);
      } catch (_) {
        if (sourceRef.current !== request) return;
        sourceData = await fetchVideoSourceClient(videoId, {
          forceFresh: true,
          showAdultPreviews: true,
        });
        if (sourceRef.current !== request) return;
        resolved = await resolveClientPlaybackSource(sourceData);
      }

      if (sourceRef.current !== request) {
        revokePreviewUrls(resolved.blobUrls);
        return;
      }
      request.blobUrls = resolved.blobUrls;
      if (!resolved.url) throw new Error('ไม่มีสตรีมวิดีโอตัวอย่าง');
      setStreamUrl(resolved.url);
      setIsLoading(false);
    } catch (err) {
      if (sourceRef.current === request) handlePreviewError(err.message);
    }
  };

  // Only the last command matters while the source or media metadata is loading.
  const applyPending = () => {
    if (pendingRef.current && playbackRef.current?.apply(pendingRef.current)) {
      pendingRef.current = null;
      return true;
    }
    return false;
  };

  const requestPlayback = (ms, play) => {
    if (!videoId || status !== 'READY') return;
    const position = ms ?? pendingRef.current?.position ?? null;
    pendingRef.current = { position, play };
    if (applyPending()) return;
    notify?.({ currentMs: position ?? 0, isPlaying: false, isLoading: true, durationMs });
    if (!sourceRef.current) loadPreview();
  };

  useImperativeHandle(timelineRef, () => ({
    seek(ms, shouldPlay = false) {
      if (Number.isFinite(ms)) requestPlayback(Math.max(0, Math.round(ms)), shouldPlay);
    },
    play() {
      requestPlayback(null, true);
    },
    pause() {
      if (sourceRef.current) requestPlayback(null, false);
    },
    setQuality(index) {
      playbackRef.current?.setQuality(index);
    },
    setVolume(value) {
      if (!Number.isFinite(value)) return;
      const level = Math.max(0, Math.min(1, value));
      // Changing the mix before the first preview must not start loading the video.
      if (playbackRef.current) playbackRef.current.setVolume(level);
      else setInitialVolume(level);
    },
    // A lazy-loaded waveform can mount after a paused video's last media event.
    sync() {
      if (sourceRef.current && lastSampleRef.current) onTimelineChange?.(lastSampleRef.current);
      playbackRef.current?.syncQuality();
    },
    prepare(ms) {
      if (!sourceRef.current) requestPlayback(ms, false);
    },
  }));

  const liveVideoRecord = useMemo(
    () => ({
      id: videoId,
      title,
      subtitle_tracks: Array.isArray(subtitleTracks) ? subtitleTracks : [],
    }),
    [videoId, title, subtitleTracks]
  );

  const canPlay = status === 'READY';

  return (
    <div
      className={`group/miniwrap relative isolate w-full overflow-hidden bg-[#121212] ${expanded ? 'h-full min-h-0 touch-manipulation' : 'aspect-video rounded-t-2xl border-b border-[#EFECE6] dark:border-white/10'} ${expanded && canPlay ? 'cursor-pointer' : ''}`}
      onClick={expanded && canPlay ? onMonitorToggle : undefined}
    >
      {isPreviewing ? (
        <>
          {streamUrl ? (
            <MiniVideoPlayer
              src={streamUrl}
              poster={posterUrl || undefined}
              title={title}
              defaultVolume={initialVolume}
              defaultAutoplay={false}
              durationHint={duration}
              currentVideo={liveVideoRecord}
              playbackRef={playbackRef}
              onReady={applyPending}
              onPlaybackError={handlePreviewError}
              onTimelineChange={notify}
              onTimelineQuality={notifyQuality}
              timelineTrack={timelineTrack}
              expanded={expanded}
            />
          ) : (
            <div className="w-full h-full bg-black" />
          )}

          {!expanded && (
            <button
              type="button"
              onClick={handleStopPreview}
              title="ปิดตัวอย่างวิดีโอ"
              className="absolute top-2 right-2 z-40 w-6 h-6 rounded-full bg-black/60 hover:bg-black/90 text-white/90 hover:text-white flex items-center justify-center backdrop-blur-xs border border-white/15 opacity-0 group-hover/miniwrap:opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {isLoading && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/65">
              <Loader2 className="w-7 h-7 animate-spin text-[#FF7A00]" />
            </div>
          )}

          {previewError && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/85 px-4 text-center text-xs text-rose-300">
              <AlertCircle className="w-5 h-5 text-rose-400" />
              <span>{previewError}</span>
            </div>
          )}
        </>
      ) : (
        <>
          {posterUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={posterUrl}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover blur-md scale-110 opacity-45 pointer-events-none select-none"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={posterUrl}
                alt={title || 'Video cover'}
                className="relative z-10 w-full h-full object-contain"
              />
            </>
          ) : !expanded && (
            <div className="w-full h-full flex items-center justify-center text-zinc-500 text-xs">
              ไม่มีภาพปก
            </div>
          )}

          {!expanded && duration > 0 && (
            <span className="absolute bottom-2.5 right-2.5 z-20 px-1.5 py-0.5 rounded bg-black/80 text-white text-[11px] font-mono font-semibold">
              {formatClock(duration)}
            </span>
          )}

          {canPlay ? !expanded && (
            <button
              type="button"
              onClick={() => requestPlayback(null, true)}
              className="absolute inset-0 z-20 flex items-center justify-center bg-black/20 hover:bg-black/40 transition group cursor-pointer"
              title="เล่นตัวอย่างวิดีโอ"
            >
              <span className="w-11 h-11 rounded-full bg-black/75 group-hover:bg-[#FF7A00] text-white flex items-center justify-center shadow-lg border border-white/20 transition transform group-hover:scale-105">
                <Play className="w-4.5 h-4.5 fill-current ml-0.5" />
              </span>
            </button>
          ) : (
            <div className="absolute top-2.5 left-2.5 z-20 px-2.5 py-1 rounded-lg bg-amber-500/90 text-white text-[11px] font-bold">
              สถานะ: {status}
            </div>
          )}
        </>
      )}
    </div>
  );
}
