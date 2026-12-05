'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './HoverVideoPreview.module.css';
import VideoCardProgress from './VideoCardProgress';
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

function PreviewLoadingBadge({ compact }) {
  return (
    <span className={`${styles.loader} ${compact ? styles.compact : ''}`}>
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" className={styles.icon}>
        <path d="M7.5 5V4a2 2 0 0 1 2-2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2" stroke="currentColor" strokeWidth="1.25" opacity="0.38" />
        <rect x="3" y="6" width="16" height="14" rx="3" stroke="currentColor" strokeWidth="1.35" opacity="0.55" />
        <rect
          x="3"
          y="6"
          width="16"
          height="14"
          rx="3"
          pathLength="100"
          stroke="#FFAE67"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray="25 75"
          className={styles.sweep}
        />
        <path d="M9.2 9.4v5l4.1-2.5z" fill="#FFE1C3" />
        <g stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className={styles.segments}>
          <path d="M6.1 16.9h2.1" />
          <path d="M10 16.9h2.1" />
          <path d="M13.9 16.9H16" />
        </g>
      </svg>
    </span>
  );
}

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
  onProgressChange,
}) {
  const videoRef = useRef(null);
  const [isReady, setIsReady] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const duration = Number(video?.duration || 0);
  const mp4Plan = useMemo(() => computePreviewReelPlan(duration), [duration]);

  useEffect(() => {
    const el = videoRef.current;
    const videoId = video?.id;
    if (!el || !videoId) return undefined;

    const previewRequest = new AbortController();
    let cancelled = false;
    let hlsInstance = null;
    let highlightBlobUrl = null;
    let rafId = null;
    let playbackMode = null;
    let segmentDurations = [];
    let lastProgress = null;

    const stopProgressLoop = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const resetProgress = () => {
      if (!lastProgress) return;
      lastProgress = null;
      onProgressChange(null);
    };

    const releaseMedia = () => {
      stopProgressLoop();
      resetProgress();
      el.onplaying = null;
      el.onwaiting = null;
      el.onerror = null;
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

    const cleanupPlayback = () => {
      cancelled = true;
      previewRequest.abort();
      releaseMedia();
    };

    const onVisibilityChange = () => {
      if (document.hidden) cleanupPlayback();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const startProgressLoop = () => {
      stopProgressLoop();
      const tick = () => {
        if (cancelled) return;
        const time = el.currentTime || 0;
        const progress = playbackMode === 'hls'
          ? getSegmentProgressFromDurations(time, segmentDurations)
          : getPreviewSegmentState(time, el.duration, playbackMode === 'mp4' ? mp4Plan : null);

        if (
          !lastProgress ||
          progress.segmentIndex !== lastProgress.segmentIndex ||
          progress.segmentCount !== lastProgress.segmentCount ||
          Math.abs(progress.segmentProgress - lastProgress.segmentProgress) >= 0.008
        ) {
          lastProgress = progress;
          onProgressChange(progress);
        }

        rafId = requestAnimationFrame(tick);
      };
      tick();
    };

    const markPlaying = () => {
      if (cancelled) return;
      setIsReady(true);
      setIsBuffering(false);
      startProgressLoop();
    };

    const markWaiting = () => {
      if (!cancelled) {
        stopProgressLoop();
        setIsBuffering(true);
      }
    };

    const markFailed = () => {
      if (!cancelled) {
        stopProgressLoop();
        resetProgress();
        setIsBuffering(false);
        setLoadFailed(true);
      }
    };

    const refreshPlayback = async (allowRetry) => {
      if (cancelled) return;
      releaseMedia();
      setIsReady(false);
      setIsBuffering(false);
      if (!allowRetry) {
        markFailed();
        return;
      }

      invalidatePreviewPayload(videoId);
      const unmasked = Boolean(isMature && !allow18Plus && revealedManually);
      const fresh = await fetchVideoPreviewClient(videoId, {
        unmasked, forceFresh: true, signal: previewRequest.signal,
      });
      if (!cancelled) await playPayload(fresh, { allowRetry: false });
    };

    const startMp4Playback = (mp4Url, { isDirectFull = false, allowRetry = true } = {}) => {
      if (cancelled) return;
      playbackMode = isDirectFull ? 'direct_mp4' : 'mp4';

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

      const handleError = () => {
        if (cancelled) return;
        el.removeEventListener('playing', markPlaying);
        el.removeEventListener('waiting', markWaiting);
        el.removeEventListener('loadedmetadata', handleLoadedMeta);
        el.removeEventListener('error', handleError);
        void refreshPlayback(allowRetry);
      };

      el.addEventListener('playing', markPlaying);
      el.addEventListener('waiting', markWaiting);
      el.addEventListener('loadedmetadata', handleLoadedMeta);
      el.addEventListener('error', handleError);
      el.play().catch(() => {});
    };

    const startHlsPlayback = async (payload, hlsModulePromise, allowRetry) => {
      if (cancelled || !payload?.playlistText) {
        markFailed();
        return;
      }
      playbackMode = 'hls';
      segmentDurations = Array.isArray(payload.segmentDurations) && payload.segmentDurations.length > 0
        ? payload.segmentDurations
        : Array.from({ length: Math.max(1, payload.segmentCount || 6) }, () => 4);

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

      let failed = false;
      const handleError = () => {
        if (cancelled || failed) return;
        failed = true;
        void refreshPlayback(allowRetry);
      };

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
          handleError();
        });
      } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = highlightBlobUrl;
        el.onerror = handleError;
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
        await startHlsPlayback(payload, hlsModulePromise || preloadHlsModule().catch(() => null), allowRetry);
      } else {
        markFailed();
      }
    };

    const boot = async () => {
      const unmasked = Boolean(isMature && !allow18Plus && revealedManually);
      // Load hls.js in parallel with single-shot preview API so there is ZERO sequential waterfall
      const hlsModulePromise = preloadHlsModule().catch(() => null);
      const payload = await fetchVideoPreviewClient(videoId, { unmasked, signal: previewRequest.signal });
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
  }, [video?.id, isMature, allow18Plus, revealedManually, mp4Plan, onProgressChange]);

  const showLoadingBadge = !loadFailed && (!isReady || isBuffering);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 z-[15] overflow-hidden"
    >
      {showLoadingBadge && <PreviewLoadingBadge compact={compactBar} />}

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

    </div>
  );
}

export default function HoverVideoPreview({ active, savedProgress, compactBar, ...props }) {
  const progressRef = useRef(null);
  const onProgressChange = useCallback((progress) => progressRef.current?.update(progress), []);

  return (
    <>
      {active && <HoverVideoPreviewPlayer {...props} compactBar={compactBar} onProgressChange={onProgressChange} />}
      <VideoCardProgress ref={progressRef} savedProgress={savedProgress} compact={compactBar} />
    </>
  );
}
