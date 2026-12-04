'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  computePreviewReelPlan,
  getPreviewSegmentState,
  getSegmentProgressFromDurations,
} from '@/lib/previewReel.mjs';
import { preloadHlsModule } from '@/lib/playbackResolver';
import {
  fetchVideoPreviewClient,
  invalidatePreviewPayload,
} from '@/lib/hoverPreviewPreference';

/**
 * Fast, zero-stutter Hover / Mobile Auto-Preview Video layer.
 * - Single-shot fetch to `/api/videos/[id]/preview?format=json` (RAM -> DB -> single Graph $batch).
 * - Mode A (`mp4`): Plays pre-baked `preview.mp4` directly.
 * - Mode B (`hls`): Plays server-resolved `#EXT-X-DISCONTINUITY` VOD highlight playlist via hls.js
 *                   with Cloudflare Worker cached segments and MSE pre-buffering (zero stutter).
 * - Mode C (`direct_mp4`): Plays direct MP4 smoothly from 6%.
 * - Clean UI: Rounded-full pill segmented bar at bottom, NO extra timer pill — only normal clip duration remains.
 */
function HoverVideoPreviewPlayer({
  video,
  isMature,
  allow18Plus,
  revealedManually,
  fit = 'cover',
  compactBar = false,
  onReadyChange,
}) {
  const videoRef = useRef(null);
  const playbackModeRef = useRef(null); // 'mp4' | 'hls' | 'direct_mp4' | null
  const segmentDurationsRef = useRef([]);
  const onReadyChangeRef = useRef(onReadyChange);
  useEffect(() => {
    onReadyChangeRef.current = onReadyChange;
  }, [onReadyChange]);

  const [isReady, setIsReady] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const duration = Number(video?.duration || 0);
  const mp4Plan = useMemo(() => computePreviewReelPlan(duration), [duration]);

  const [barState, setBarState] = useState(() => ({
    segmentIndex: 0,
    segmentCount: Math.max(1, Math.min(8, mp4Plan?.clipCount || 6)),
    segmentProgress: 0,
  }));

  useEffect(() => {
    onReadyChangeRef.current?.(isReady);
  }, [isReady]);

  useEffect(() => () => {
    onReadyChangeRef.current?.(false);
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    const videoId = video?.id;
    if (!el || !videoId) return undefined;

    let cancelled = false;
    let hlsInstance = null;
    let highlightBlobUrl = null;
    let rafId = null;

    const stopProgressLoop = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const cleanupPlayback = () => {
      cancelled = true;
      stopProgressLoop();
      if (hlsInstance) {
        try { hlsInstance.destroy(); } catch {}
        hlsInstance = null;
      }
      if (highlightBlobUrl) {
        try { URL.revokeObjectURL(highlightBlobUrl); } catch {}
        highlightBlobUrl = null;
      }
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {}
    };

    const onVisibilityChange = () => {
      if (document.hidden) cleanupPlayback();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const startProgressLoop = () => {
      stopProgressLoop();
      const tick = () => {
        if (cancelled) return;
        const mode = playbackModeRef.current;
        const t = el.currentTime || 0;
        const dur = el.duration || 0;

        if (mode === 'hls' && segmentDurationsRef.current.length > 0) {
          const next = getSegmentProgressFromDurations(t, segmentDurationsRef.current);
          setBarState((prev) =>
            prev.segmentIndex === next.segmentIndex &&
            prev.segmentCount === next.segmentCount &&
            Math.abs(prev.segmentProgress - next.segmentProgress) < 0.008
              ? prev
              : next
          );
        } else if (mode === 'mp4') {
          const next = getPreviewSegmentState(t, dur, mp4Plan);
          setBarState((prev) =>
            prev.segmentIndex === next.segmentIndex &&
            prev.segmentCount === next.segmentCount &&
            Math.abs(prev.segmentProgress - next.segmentProgress) < 0.008
              ? prev
              : {
                  segmentIndex: next.segmentIndex,
                  segmentCount: next.segmentCount,
                  segmentProgress: next.segmentProgress,
                }
          );
        } else if (mode === 'direct_mp4' && dur > 0) {
          const pct = Math.min(1, Math.max(0, t / dur));
          setBarState((prev) =>
            prev.segmentCount === 1 && Math.abs(prev.segmentProgress - pct) < 0.008
              ? prev
              : { segmentIndex: 0, segmentCount: 1, segmentProgress: pct }
          );
        }

        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    const markPlaying = () => {
      if (cancelled) return;
      setIsReady(true);
      setIsBuffering(false);
      startProgressLoop();
    };

    const markWaiting = () => {
      if (!cancelled) setIsBuffering(true);
    };

    const markFailed = () => {
      if (!cancelled) {
        setIsBuffering(false);
        setLoadFailed(true);
      }
    };

    const startMp4Playback = (mp4Url, { isDirectFull = false, allowRetry = true } = {}) => {
      if (cancelled) return;
      playbackModeRef.current = isDirectFull ? 'direct_mp4' : 'mp4';
      setBarState({
        segmentIndex: 0,
        segmentCount: isDirectFull ? 1 : Math.max(1, mp4Plan?.clipCount || 1),
        segmentProgress: 0,
      });

      el.loop = true;
      el.muted = true;
      el.playsInline = true;
      el.src = mp4Url;

      const handleLoadedMeta = () => {
        if (cancelled) return;
        if (isDirectFull && el.duration > 20) {
          try { el.currentTime = el.duration * 0.06; } catch {}
        }
        el.play().catch(() => {});
      };

      const handleError = async () => {
        if (cancelled) return;
        el.removeEventListener('playing', markPlaying);
        el.removeEventListener('waiting', markWaiting);
        el.removeEventListener('loadedmetadata', handleLoadedMeta);
        el.removeEventListener('error', handleError);
        if (allowRetry) {
          invalidatePreviewPayload(videoId);
          const unmasked = Boolean(isMature && !allow18Plus && revealedManually);
          const fresh = await fetchVideoPreviewClient(videoId, { unmasked, forceFresh: true });
          if (!cancelled && fresh?.available) {
            await playPayload(fresh, { allowRetry: false });
            return;
          }
        }
        markFailed();
      };

      el.addEventListener('playing', markPlaying);
      el.addEventListener('waiting', markWaiting);
      el.addEventListener('loadedmetadata', handleLoadedMeta);
      el.addEventListener('error', handleError);
      el.play().catch(() => {});
    };

    const startHlsPlayback = async (payload, hlsModulePromise) => {
      if (cancelled || !payload?.playlistText) {
        markFailed();
        return;
      }
      playbackModeRef.current = 'hls';
      const durations = Array.isArray(payload.segmentDurations) && payload.segmentDurations.length > 0
        ? payload.segmentDurations
        : Array.from({ length: Math.max(1, payload.segmentCount || 6) }, () => 4);
      segmentDurationsRef.current = durations;
      setBarState({
        segmentIndex: 0,
        segmentCount: durations.length,
        segmentProgress: 0,
      });

      highlightBlobUrl = URL.createObjectURL(
        new Blob([payload.playlistText], { type: 'application/vnd.apple.mpegurl' })
      );

      el.muted = true;
      el.playsInline = true;
      el.loop = true;
      el.onplaying = markPlaying;
      el.onwaiting = markWaiting;

      const Hls = await hlsModulePromise;
      if (cancelled) return;

      if (Hls && Hls.isSupported()) {
        let recoveredMediaError = false;
        hlsInstance = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          autoStartLoad: true,
          startFragPrefetch: true,
          // Pre-buffer upcoming highlight scenes and retain full loop in MSE for zero-stutter transitions
          maxBufferLength: 16,
          maxMaxBufferLength: 32,
          backBufferLength: 40,
          nudgeMaxRetry: 5,
        });
        hlsInstance.loadSource(highlightBlobUrl);
        hlsInstance.attachMedia(el);
        hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!cancelled) el.play().catch(() => {});
        });
        hlsInstance.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data?.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMediaError && hlsInstance) {
            recoveredMediaError = true;
            try {
              hlsInstance.recoverMediaError();
              return;
            } catch {}
          }
          markFailed();
          cleanupPlayback();
        });
      } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = highlightBlobUrl;
        el.onerror = markFailed;
        el.play().catch(() => {});
      } else {
        markFailed();
      }
    };

    const playPayload = async (payload, { allowRetry = true, hlsModulePromise = null } = {}) => {
      if (cancelled || !payload?.available) {
        markFailed();
        return;
      }
      if (payload.mode === 'mp4' && payload.url) {
        startMp4Playback(payload.url, { isDirectFull: false, allowRetry });
      } else if (payload.mode === 'direct_mp4' && payload.url) {
        startMp4Playback(payload.url, { isDirectFull: true, allowRetry });
      } else if (payload.mode === 'hls' && payload.playlistText) {
        await startHlsPlayback(payload, hlsModulePromise || preloadHlsModule());
      } else {
        markFailed();
      }
    };

    const boot = async () => {
      const unmasked = Boolean(isMature && !allow18Plus && revealedManually);
      // Load hls.js in parallel with single-shot preview API so there is ZERO sequential waterfall
      const hlsModulePromise = preloadHlsModule().catch(() => null);
      const payload = await fetchVideoPreviewClient(videoId, { unmasked });
      if (cancelled) return;
      if (!payload?.available) {
        markFailed();
        return;
      }
      await playPayload(payload, { allowRetry: true, hlsModulePromise });
    };

    void boot();

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      cleanupPlayback();
    };
  }, [video?.id, isMature, allow18Plus, revealedManually, mp4Plan]);

  const showSpinner = !loadFailed && (!isReady || isBuffering);
  const barInsetClass = compactBar ? 'left-2 right-2 bottom-1 gap-1' : 'left-3 right-3 bottom-1.5 gap-1';
  const trackHeightClass = compactBar ? 'h-[3.5px]' : 'h-1';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 z-[15] overflow-hidden"
    >
      {/* Top-right loading / buffering spinner so user clearly knows the preview player is loading */}
      {showSpinner && (
        <div
          className={`absolute z-30 flex items-center justify-center rounded-full bg-black/60 backdrop-blur-md border border-white/15 shadow-sm transition-opacity duration-150 ${
            compactBar ? 'top-1.5 right-1.5 w-6 h-6' : 'top-2.5 right-2.5 w-7 h-7'
          }`}
        >
          <Loader2
            className={`text-white animate-spin ${compactBar ? 'w-3.5 h-3.5' : 'w-4 h-4'}`}
          />
        </div>
      )}

      {/* Moving preview video layer (stays invisible until first frame plays -> zero black flash) */}
      <div
        className={`absolute inset-0 transition-opacity duration-200 ${
          isReady ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="absolute inset-0 bg-black/90" />
        <video
          ref={videoRef}
          muted
          playsInline
          preload="auto"
          tabIndex={-1}
          disablePictureInPicture
          disableRemotePlayback
          className={`relative w-full h-full ${fit === 'contain' ? 'object-contain' : 'object-cover'}`}
        />
        {/* Subtle bottom scrim so rounded-full pill segments stay crisp on bright scenes */}
        <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/60 via-black/20 to-transparent" />
      </div>

      {/* Rounded-full pill segmented progress bar (NO top-right timer pill; full clip duration remains) */}
      {isReady && (
        <div
          className={`absolute ${barInsetClass} z-20 flex items-center`}
        >
          {Array.from({ length: barState.segmentCount }).map((_, idx) => {
            const fillPct =
              idx < barState.segmentIndex
                ? 100
                : idx === barState.segmentIndex
                  ? Math.round(barState.segmentProgress * 100)
                  : 0;
            return (
              <div
                key={idx}
                className={`flex-1 ${trackHeightClass} rounded-full bg-white/30 overflow-hidden backdrop-blur-[1px]`}
              >
                <div
                  className="h-full rounded-full bg-[#FF7A00] will-change-[width]"
                  style={{ width: `${fillPct}%` }}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function HoverVideoPreview({ active, ...props }) {
  if (!active) return null;
  return <HoverVideoPreviewPlayer {...props} />;
}
