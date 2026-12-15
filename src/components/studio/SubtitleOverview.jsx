'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadSubtitleOverview } from '@/lib/subtitleAudio.mjs';
import styles from './SubtitleOverview.module.css';

const empty = new Float32Array(0);

export function useSubtitleOverview(videoId, durationMs, enabled) {
  const [snapshot, setSnapshot] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setSnapshot(previous => previous && { ...previous, error: '' });
    setAttempt(value => value + 1);
  }, []);
  useEffect(() => {
    if (!enabled || !videoId || !durationMs) return;
    let timer;
    let controller;
    function stop() {
      clearTimeout(timer);
      controller?.abort();
    }
    function resume() {
      stop();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      // Let the detailed visible waveform request the first range. A brief
      // visit to the editor should not start a full audio scan.
      timer = setTimeout(() => {
        loadSubtitleOverview({
          videoId, durationMs, signal,
          onProgress: data => setSnapshot({ ...data, videoId }),
        }).catch(error => {
          if (signal.aborted) return;
          setSnapshot(prev => ({
            ...(prev?.videoId === videoId && prev.endMs === durationMs ? prev : null),
            videoId, startMs: 0, endMs: durationMs, error: error.message,
          }));
        });
      }, 300);
    }
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [videoId, durationMs, enabled, attempt]);
  return useMemo(() => {
    const active = enabled && snapshot?.videoId === videoId && snapshot?.endMs === durationMs;
    return {
      peaks: empty, startMs: 0, endMs: durationMs, progress: 0, error: '', retry,
      ...(active ? snapshot : null),
    };
  }, [snapshot, videoId, durationMs, enabled, retry]);
}

const clamp = n => Math.min(1, Math.max(0, n));

export default function SubtitleOverview({
  overview, durationMs, startMs, endMs, currentMs, cues, onPan, onSeek,
}) {
  const canvas = useRef(null);
  const thumb = useRef(null);
  const drag = useRef(null);
  const { peaks, progress } = overview;
  const markers = progress < 1 ? cues : null;

  useEffect(() => {
    const el = canvas.current;
    if (!el || !durationMs) return;
    function paint() {
      const width = el.clientWidth;
      const height = el.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      const ctx = el.getContext('2d');
      ctx.scale(dpr, dpr);
      // Cue positions make the whole recording navigable before audio loads.
      if (markers) {
        ctx.fillStyle = '#888b9290';
        for (const cue of markers) {
          ctx.fillRect(cue.startMs / durationMs * width, height - 3,
            Math.max(1, (cue.endMs - cue.startMs) / durationMs * width), 2);
        }
      }
      if (!peaks.length) return;
      ctx.fillStyle = '#858c97';
      for (let x = 0; x < width; x += 2) {
        const until = Math.min(peaks.length, Math.ceil((x + 2) * peaks.length / width));
        let peak = 0;
        for (let i = Math.floor(x * peaks.length / width); i < until; i++) peak = Math.max(peak, peaks[i]);
        const size = peak * (height - 6);
        if (size) ctx.fillRect(x, (height - size) / 2, 1.4, size);
      }
    }
    paint();
    const resize = new ResizeObserver(paint);
    resize.observe(el);
    return () => resize.disconnect();
  }, [durationMs, peaks, markers]);

  if (!(durationMs > 0)) return null;
  const span = endMs - startMs;
  const travel = Math.max(0, durationMs - span);
  const position = travel ? clamp(startMs / travel) * 100 : 0;

  function move(event) {
    const item = drag.current;
    if (!item || item.id !== event.pointerId) return;
    const x = event.clientX - item.x;
    if (!item.moved && Math.abs(x) < 3) return;
    item.moved = true;
    if (travel) onPan(Math.round(clamp(item.origin + x / item.width) * travel));
  }

  return (
    <div
      className={styles.overview} tabIndex={0} role="group" aria-label="ไทม์ไลน์ทั้งคลิป"
      title="คลิกเพื่อไปยังเวลา · ลากเพื่อเลื่อนไทม์ไลน์"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        const box = event.currentTarget.getBoundingClientRect();
        const frame = thumb.current.getBoundingClientRect();
        if (!box.width) return;
        const x = event.clientX;
        const inside = x >= frame.left && x <= frame.right;
        const width = Math.max(1, box.width - frame.width);
        const origin = inside ? position / 100 : (x - box.left - frame.width / 2) / width;
        drag.current = { id: event.pointerId, x, width, origin, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={event => {
        if (drag.current?.id !== event.pointerId) return;
        move(event);
        if (!drag.current.moved) {
          const box = event.currentTarget.getBoundingClientRect();
          onSeek(Math.round(clamp((event.clientX - box.left) / box.width) * durationMs));
        }
        drag.current = null;
      }}
      onLostPointerCapture={() => { drag.current = null; }}
    >
      <canvas ref={canvas} aria-hidden="true"/>
      <div ref={thumb} className={styles.frame} style={{
        left: position + '%', width: clamp(span / durationMs) * 100 + '%', transform: 'translateX(-' + position + '%)',
      }} />
      <div className={styles.playhead} style={{ left: clamp(currentMs / durationMs) * 100 + '%' }} />
    </div>
  );
}
