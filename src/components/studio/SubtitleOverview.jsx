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
  const { peaks, rms, progress } = overview;
  const markers = progress < 1 ? cues : null;

  useEffect(() => {
    const el = canvas.current;
    if (!el || !durationMs) return;
    function paint() {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (!width || !height) return;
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
      const maxH = Math.max(2, height - 4);
      const midY = height / 2;
      const count = Math.max(1, Math.round(width));
      const peakCols = new Float32Array(count);
      const rmsCols = rms?.length ? new Float32Array(count) : null;
      for (let x = 0; x < count; x++) {
        const from = Math.floor(x * peaks.length / count);
        const until = Math.min(peaks.length, Math.max(from + 1, Math.floor((x + 1) * peaks.length / count)));
        let peak = 0;
        let rmsSum = 0;
        let n = 0;
        for (let i = from; i < until; i++) {
          if (peaks[i] > peak) peak = peaks[i];
          if (rmsCols) {
            rmsSum += rms[i] * rms[i];
            n++;
          }
        }
        peakCols[x] = peak;
        if (rmsCols && n) rmsCols[x] = Math.sqrt(rmsSum / n);
      }
      const drawLayer = (values, color) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, midY - values[0] * maxH * 0.5);
        for (let x = 0; x < count; x++) ctx.lineTo(x + 0.5, midY - values[x] * maxH * 0.5);
        ctx.lineTo(width, midY - values[count - 1] * maxH * 0.5);
        ctx.lineTo(width, midY + values[count - 1] * maxH * 0.5);
        for (let x = count - 1; x >= 0; x--) ctx.lineTo(x + 0.5, midY + values[x] * maxH * 0.5);
        ctx.lineTo(0, midY + values[0] * maxH * 0.5);
        ctx.closePath();
        ctx.fill();
      };
      drawLayer(peakCols, rmsCols ? 'rgba(133, 140, 151, 0.45)' : '#858c97');
      if (rmsCols) drawLayer(rmsCols, '#858c97');
    }
    paint();
    const resize = new ResizeObserver(paint);
    resize.observe(el);
    return () => resize.disconnect();
  }, [durationMs, peaks, rms, markers]);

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
      className={styles.overview} role="group" aria-label="ไทม์ไลน์ทั้งคลิป"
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
