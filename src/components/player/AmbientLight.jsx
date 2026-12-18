'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const FADE_MS = 1800;

// Fullscreen only. Keep mobile tuning independent of desktop and the page halo.
const MOBILE_FULLSCREEN_AMBIENT = {
  canvasClassName: 'left-1/2 top-1/2 h-auto -translate-x-1/2 -translate-y-1/2',
  blur: 60,
  color: 'saturate(1.2) brightness(0.9)',
  transform: 'scale(1.2)',
  opacity: 0.55,
};

const DESKTOP_FULLSCREEN_AMBIENT = {
  canvasClassName: 'left-1/2 top-1/2 h-auto -translate-x-1/2 -translate-y-1/2',
  filter: 'blur(100px) saturate(1) brightness(0.70)',
  transform: 'scale(0.9, 0.9) translateZ(0)',
  opacity: 0.65,
};

const OUTER_AMBIENT = {
  canvasClassName: 'inset-2 h-[calc(100%-16px)] w-[calc(100%-16px)] rounded-3xl',
  filter: 'blur(100px) saturate(1) brightness(0.70)',
  transform: 'scale(1.2) translateZ(0)',
  opacity: 0.65,
};

export default function AmbientLight({
  videoRef,
  storyboard = null,
  poster = null,
  enabled = true,
  variant = 'halo',
  isMobileView = false,
  aspectRatio = 16 / 9,
  backdropWidth = 0,
  onTransition = null,
  preferStoryboardOnly = false,
  className = '',
}) {
  const isEnabled = Boolean(enabled);
  const isBackdrop = variant === 'backdrop';
  const mobileBackdrop = isBackdrop && isMobileView;
  const filterWidth = mobileBackdrop ? backdropWidth : 0;
  const [hasStarted, setHasStarted] = useState(false);
  const [activeLayer, setActiveLayer] = useState(0);
  const [prefiltered, setPrefiltered] = useState(false);
  const scratchRef = useRef(null);

  const canvasRef0 = useRef(null);
  const canvasRef1 = useRef(null);
  const activeLayerRef = useRef(0);
  const lastKeyRef = useRef('');
  const canUseDirectVideoRef = useRef(true);
  const corsCheckedRef = useRef(false);

  const resolveTile = useCallback((sec, effectivePoster) => {
    const safeSec = Math.max(0, sec || 0);
    const cues = storyboard?.cuesSD?.length ? storyboard.cuesSD : storyboard?.cues || [];
    const spriteMap = storyboard?.spriteMap || {};

    // 1. WebVTT Cues
    if (cues.length > 0) {
      let cue = cues.find((c) => safeSec >= c.start && safeSec < c.end);
      if (!cue) {
        const interval = storyboard?.interval || 5;
        const estIdx = Math.min(cues.length - 1, Math.max(0, Math.floor(safeSec / interval)));
        cue = cues[estIdx] || cues[0];
      }

      if (cue && cue.url) {
        const cols = cue.cols || 10;
        const rows = cue.rows || 10;
        const col = cue.col ?? 0;
        const row = cue.row ?? 0;
        return {
          key: `${cue.url}_${col}_${row}`,
          url: cue.url,
          col,
          row,
          cols,
          rows,
          isSprite: true,
        };
      }
    }

    // 2. Sprite Map 10x10 Fallback
    if (Object.keys(spriteMap).length > 0) {
      const INTERVAL = storyboard?.interval || 5;
      const frameIndex = Math.floor(safeSec / INTERVAL);
      const sheetIndex = Math.floor(frameIndex / 100) + 1;
      const indexInSheet = frameIndex % 100;
      const col = indexInSheet % 10;
      const row = Math.floor(indexInSheet / 10);

      const sheetPadded = String(sheetIndex).padStart(3, '0');
      const resolvedUrl =
        spriteMap[`sprite_sd_${sheetPadded}.jpg`] ||
        spriteMap[`sprite_${sheetPadded}.jpg`] ||
        spriteMap[`sprite_hd_${sheetPadded}.jpg`];

      if (resolvedUrl) {
        return {
          key: `${resolvedUrl}_${col}_${row}`,
          url: resolvedUrl,
          col,
          row,
          cols: 10,
          rows: 10,
          isSprite: true,
        };
      }
    }

    // 3. Poster Thumbnail
    if (effectivePoster) {
      return {
        key: `poster_${effectivePoster}`,
        url: effectivePoster,
        isSprite: false,
      };
    }

    return null;
  }, [storyboard]);

  const loadImage = (url) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => {
        const fallbackImg = new Image();
        fallbackImg.onload = () => resolve(fallbackImg);
        fallbackImg.onerror = reject;
        fallbackImg.src = url;
      };
      img.src = url;
    });

  const drawToNextCanvas = useCallback((drawCallback) => {
    const nextIdx = activeLayerRef.current === 0 ? 1 : 0;
    const canvas = nextIdx === 0 ? canvasRef0.current : canvasRef1.current;
    if (!canvas) return false;

    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    try {
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      // Bake the blur into the 48×27 bitmap once per tile. A CSS filter on the
      // scaled layer otherwise covers millions of physical pixels on phones.
      const bake = filterWidth > 0 && 'filter' in ctx;
      if (bake) {
        if (!scratchRef.current) {
          const scratch = document.createElement('canvas');
          scratch.width = width;
          scratch.height = height;
          scratchRef.current = scratch;
        }
        const scratch = scratchRef.current;
        const input = scratch.getContext('2d');
        input.clearRect(0, 0, width, height);
        drawCallback(input, width, height);
        const { blur, color } = MOBILE_FULLSCREEN_AMBIENT;
        ctx.filter = `blur(${blur * width / filterWidth}px) ${color}`;
        try {
          ctx.drawImage(scratch, 0, 0);
        } finally {
          ctx.filter = 'none';
        }
      } else {
        drawCallback(ctx, width, height);
      }
      setPrefiltered(bake);
      if (onTransition && mobileBackdrop) {
        const start = performance.now();
        onTransition({ start, end: start + FADE_MS });
      }
      activeLayerRef.current = nextIdx;
      setActiveLayer(nextIdx);
      return true;
    } catch (err) {
      return false;
    }
  }, [filterWidth, mobileBackdrop, onTransition]);

  useEffect(() => {
    if (!isEnabled) {
      // Enabling this layer again mounts blank canvases, even while playback is paused.
      lastKeyRef.current = '';
      onTransition?.(null);
      return;
    }

    let disposed = false;
    // Videos can share this player for hours. Retain only the current sheet,
    // including its in-flight request, for the lifetime of this effect.
    let sheet = null;
    let revision = 0;
    const mobile = isMobileView || (!isBackdrop && window.matchMedia('(pointer: coarse)').matches);

    const updateAmbient = async (forceInitial = false) => {
      if (typeof document !== 'undefined' && document.hidden) return;

      const video = videoRef?.current;
      if (!video) return;

      const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
      if (isPlaying || video.currentTime > 0.3) {
        setHasStarted(true);
      }

      // Skip periodic timer redraws when video is paused & already drawn at least once
      if (!forceInitial && lastKeyRef.current && (video.paused || video.ended)) {
        return;
      }

      const request = ++revision;
      // 1. ดึงจาก <video> โดยตรงเฉพาะคลิปความละเอียดต่ำกว่า 1080p และไม่ใช่ HDR
      //    สำหรับ 1080p / 2K / 4K / HDR ให้ข้ามไปใช้ Storyboard/Poster แทนเพื่อป้องกัน GPU Readback stall (drop frames)
      //    และรักษา Hardware HDR Overlay บน Windows DX11 / Android SurfaceFlinger ให้ทำงานเต็มประสิทธิภาพ
      const hasStoryboardOrPoster = Boolean(
        (storyboard?.cuesSD && storyboard.cuesSD.length > 0) ||
        (storyboard?.cues && storyboard.cues.length > 0) ||
        (storyboard?.spriteMap && Object.keys(storyboard.spriteMap).length > 0) ||
        poster
      );
      const avoidVideoReadback =
        preferStoryboardOnly ||
        (mobile && hasStoryboardOrPoster) ||
        (hasStoryboardOrPoster && (video.videoWidth >= 1920 || video.videoHeight >= 1080));

      if (!avoidVideoReadback && canUseDirectVideoRef.current && video.readyState >= 2 && video.videoWidth > 0) {
        const timeBucket = Math.floor(mobile ? video.currentTime / 5 : video.currentTime * 1.2);
        const videoKey = `video_frame_${timeBucket}`;
        if (lastKeyRef.current !== videoKey) {
          const needsCorsCheck = !corsCheckedRef.current;
          const ok = drawToNextCanvas((ctx, w, h) => {
            ctx.drawImage(video, 0, 0, w, h);
            if (needsCorsCheck) {
              ctx.getImageData(0, 0, 1, 1);
            }
          });
          if (ok) {
            corsCheckedRef.current = true;
            lastKeyRef.current = videoKey;
            return;
          } else {
            canUseDirectVideoRef.current = false;
          }
        } else {
          return;
        }
      }

      // 2. ดึงจาก Storyboard / Poster
      const sec = video.currentTime || 0;
      const tile = resolveTile(sec, poster);
      if (!tile) return;
      const cropPoster = isBackdrop && !tile.isSprite;
      const tileKey = `${tile.key}_${filterWidth}_${cropPoster ? aspectRatio : ''}`;
      if (tileKey === lastKeyRef.current) return;

      try {
        if (sheet?.url !== tile.url) sheet = { url: tile.url, image: loadImage(tile.url) };
        const img = await sheet.image;
        if (disposed || request !== revision || document.hidden) return;
        const ok = drawToNextCanvas((ctx, w, h) => {
          if (tile.isSprite) {
            const tileW = img.naturalWidth / tile.cols;
            const tileH = img.naturalHeight / tile.rows;
            const sx = tile.col * tileW;
            const sy = tile.row * tileH;
            const insetX = tileW * 0.03;
            const insetY = tileH * 0.03;
            ctx.drawImage(
              img,
              sx + insetX,
              sy + insetY,
              tileW - insetX * 2,
              tileH - insetY * 2,
              0,
              0,
              w,
              h
            );
          } else if (cropPoster) {
            // Custom posters can have a different aspect ratio from the video frame.
            const sourceWidth = Math.min(img.naturalWidth, img.naturalHeight * aspectRatio);
            const sourceHeight = sourceWidth / aspectRatio;
            ctx.drawImage(
              img,
              (img.naturalWidth - sourceWidth) / 2,
              (img.naturalHeight - sourceHeight) / 2,
              sourceWidth,
              sourceHeight,
              0,
              0,
              w,
              h
            );
          } else {
            ctx.drawImage(img, 0, 0, w, h);
          }
        });

        if (ok) {
          lastKeyRef.current = tileKey;
        }
      } catch (e) {
        if (request === revision) sheet = null;
      }
    };

    updateAmbient(true);
    const timer = setInterval(() => updateAmbient(false), 1500);
    const onVisibilityChange = () => {
      if (!document.hidden) updateAmbient(true);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const video = videoRef?.current;
    const onPlayOrSeek = () => {
      setHasStarted(true);
      updateAmbient(true);
    };
    const onLoaded = () => updateAmbient(true);
    video?.addEventListener('playing', onPlayOrSeek, { passive: true });
    video?.addEventListener('seeked', onPlayOrSeek, { passive: true });
    video?.addEventListener('loadeddata', onLoaded, { passive: true });

    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      video?.removeEventListener('playing', onPlayOrSeek);
      video?.removeEventListener('seeked', onPlayOrSeek);
      video?.removeEventListener('loadeddata', onLoaded);
    };
  }, [isEnabled, isBackdrop, aspectRatio, videoRef, storyboard, resolveTile, poster, preferStoryboardOnly, isMobileView, drawToNextCanvas, filterWidth, onTransition]);

  if (!isEnabled) return null;

  const appearance = isBackdrop
    ? (isMobileView ? MOBILE_FULLSCREEN_AMBIENT : DESKTOP_FULLSCREEN_AMBIENT)
    : OUTER_AMBIENT;
  // The small bitmap carries a normalized frame. Display it at the video's aspect ratio.
  const backdropSize = isBackdrop
    ? { width: backdropWidth || '100%', aspectRatio }
    : undefined;

  const canvasLayerStyle = (isActive) => ({
    ...backdropSize,
    filter: mobileBackdrop
      ? (prefiltered ? 'none' : `blur(${appearance.blur}px) ${appearance.color}`)
      : appearance.filter,
    transform: appearance.transform,
    opacity: isActive ? appearance.opacity : 0,
    transitionDuration: `${FADE_MS}ms`,
  });

  const canvasClassName = `absolute ${appearance.canvasClassName} transition-opacity ease-in-out ${mobileBackdrop ? '' : 'will-change-[opacity]'}`;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 z-0 select-none ${isBackdrop ? 'overflow-hidden' : 'overflow-visible'} transition-opacity duration-[2200ms] ease-out ${hasStarted ? 'opacity-100' : 'opacity-0'
        } ${className}`}
    >
      {/* Layer 0 */}
      <canvas
        ref={canvasRef0}
        width={48}
        height={27}
        className={canvasClassName}
        style={canvasLayerStyle(activeLayer === 0)}
      />

      {/* Layer 1 */}
      <canvas
        ref={canvasRef1}
        width={48}
        height={27}
        className={canvasClassName}
        style={canvasLayerStyle(activeLayer === 1)}
      />
    </div>
  );
}
