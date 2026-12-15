'use client';

import { memo, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  AudioLines, ChevronLeft, ChevronRight, Keyboard, Link2, LocateFixed, Magnet, Monitor, ScanLine, Trash2, X, Layers, Loader2, Pause, Play,
  Repeat1, RotateCw, SkipBack, SkipForward, ZoomIn, ZoomOut,
} from 'lucide-react';
import Select from '@/components/ui/Select';
import SubtitleOverview, { useSubtitleOverview } from './SubtitleOverview';
import SubtitleVolume from './SubtitleVolume';
import { subtitleShortcut } from '@/lib/subtitleShortcuts.mjs';
import { getCachedSubtitlePeaks, loadSubtitlePeaks } from '@/lib/subtitleAudio.mjs';
import {
  followPlayhead, hasCueOverlap, resolveFreeMove, rulerInterval, snapEdge, snapMoveRange,
  syncPartnerCueTiming, timelineViewport, timelineWindow, zoomViewport, trimBounds, trimPosition, visibleWaveform,
} from '@/lib/subtitleTimeline.mjs';
import { formatMsToSrtTimestamp } from '@/lib/subtitleUtils';
import styles from './SubtitleWaveform.module.css';

const clock = ms => formatMsToSrtTimestamp(ms).replace(/^00:/, '').replace(',', '.');
const percent = (ms, view) => 100 * (ms - view.startMs) / view.spanMs;
const overlaps = (cue, view) => cue && cue.endMs > view.startMs && cue.startMs < view.endMs;

function position(cue, view) {
  return {
    left: Math.max(0, percent(cue.startMs, view)) + '%',
    right: Math.max(0, 100 - percent(cue.endMs, view)) + '%',
  };
}

function clipLayout(cue, view) {
  const rawLeft = percent(cue.startMs, view);
  const rawRight = percent(cue.endMs, view);
  const rawWidth = rawRight - rawLeft;
  if (rawWidth > 100) {
    return {
      style: {
        left: Math.max(0, rawLeft) + '%',
        right: Math.max(0, 100 - rawRight) + '%',
      },
      clipLeft: rawLeft < 0 || undefined,
      clipRight: rawRight > 100 || undefined,
    };
  }
  return {
    style: {
      left: rawLeft + '%',
      width: `max(2px, calc(${rawWidth}% - 2px))`,
    },
    clipLeft: undefined,
    clipRight: undefined,
  };
}

function Tool({ icon: Icon, label, keys, onClick, ...props }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={keys ? label + ' (' + keys + ')' : label}
      onClick={event => {
        onClick?.(event);
        if (event.detail > 0) event.currentTarget.blur();
      }}
      {...props}
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}

const Ruler = memo(function Ruler({ view, width }) {
  const { startMs, endMs, spanMs } = view;
  const labelWidth = endMs >= 3600000 ? 100 : 76;
  const interval = rulerInterval(spanMs, width, labelWidth);
  const minor = interval / 4;
  const marks = [];
  for (let ms = Math.ceil(startMs / minor) * minor; ms <= endMs; ms += minor) {
    const x = percent(ms, view);
    const major = ms % interval === 0;
    const margin = Math.min(x, 100 - x) * width / 100;
    marks.push(
      <div key={ms} className={major ? styles.tick : styles.minor} style={{ left: x + '%' }}>
        {major && margin >= labelWidth / 2 - 6 && (
          <span>{clock(ms).slice(0, interval < 100 ? -1 : interval < 1000 ? -2 : -4)}</span>
        )}
      </div>
    );
  }
  return <div className={styles.ruler} aria-hidden="true">{marks}</div>;
});

function WaveCanvas({ videoId, durationMs, view, width, expanded, selection, overview }) {
  const canvas = useRef(null);
  const peaks = useRef(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(Math.round(entry.contentRect.height)));
    observer.observe(peaks.current);
    return () => observer.disconnect();
  }, []);
  const [result, setResult] = useState(null);
  const { startMs, endMs } = view;

  // Keep decoding anchored to audio blocks. Only drawing needs to follow every
  // pixel when the user scrolls or the playhead pushes the ruler forward.
  const coarse = view.spanMs > 96000;
  const blockStart = Math.floor(startMs / 30000) * 30000;
  const blockEnd = Math.min(durationMs, Math.ceil(endMs / 30000) * 30000);
  const cached = useMemo(() => coarse ? null : getCachedSubtitlePeaks({
    videoId, startMs: blockStart, endMs: blockEnd, durationMs,
  }), [coarse, videoId, blockStart, blockEnd, durationMs]);
  const matching = result?.videoId === videoId && result?.startMs === blockStart && result.endMs === blockEnd;
  const audio = coarse ? overview?.peaks?.length && overview : cached || (matching && result.audio);
  const error = !audio && (coarse ? overview?.error : matching && result.error);
  useEffect(() => {
    if (coarse || audio || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      const request = { videoId, startMs: blockStart, endMs: blockEnd };
      try {
        const data = await loadSubtitlePeaks({ ...request, durationMs, signal });
        if (!signal.aborted) setResult({ ...request, audio: data });
      } catch (err) {
        if (!signal.aborted) setResult({ ...request, error: err.message || 'โหลดคลื่นเสียงไม่สำเร็จ' });
      }
    }, 65);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [videoId, blockStart, blockEnd, durationMs, audio, error, coarse]);

  const from = selection?.startMs;
  const to = selection?.endMs;
  useEffect(() => {
    if (!audio || !width || !height || !canvas.current) return;
    const element = canvas.current;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(width * scale);
    element.width = pixelWidth;
    element.height = Math.round(height * scale);
    const ctx = element.getContext('2d');
    ctx.scale(scale, scale);
    const count = Math.max(1, Math.min(pixelWidth, 3200));
    const { peaks: peakBins, rms: rmsBins } = visibleWaveform(audio, startMs, endMs, count);
    const step = width / count;
    const maxH = Math.max(2, height - 4);
    const midY = height / 2;
    const span = endMs - startMs;
    const hasSelection = Number.isFinite(from) && Number.isFinite(to) && to > from && span > 0;
    const selStart = hasSelection ? Math.max(0, Math.floor(((from - startMs) / span) * count)) : -1;
    const selEnd = hasSelection ? Math.min(count, Math.ceil(((to - startMs) / span) * count)) : -1;

    const drawBand = (values, start, end, color) => {
      if (!values || end <= start) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      const firstHalf = Math.min(1, values[start]) * maxH * 0.5;
      const lastHalf = Math.min(1, values[end - 1]) * maxH * 0.5;
      ctx.moveTo(start * step, midY - firstHalf);
      for (let i = start; i < end; i++) {
        const half = Math.min(1, values[i]) * maxH * 0.5;
        ctx.lineTo((i + 0.5) * step, midY - half);
      }
      ctx.lineTo(end * step, midY - lastHalf);
      ctx.lineTo(end * step, midY + lastHalf);
      for (let i = end - 1; i >= start; i--) {
        const half = Math.min(1, values[i]) * maxH * 0.5;
        ctx.lineTo((i + 0.5) * step, midY + half);
      }
      ctx.lineTo(start * step, midY + firstHalf);
      ctx.closePath();
      ctx.fill();
    };

    const drawRange = (start, end, peakColor, rmsColor) => {
      if (end <= start) return;
      drawBand(peakBins, start, end, peakColor);
      if (rmsBins) drawBand(rmsBins, start, end, rmsColor);
    };

    const peakBase = rmsBins ? 'rgba(138, 143, 153, 0.44)' : '#8a8f99';
    const rmsBase = '#8a8f99';
    const peakHot = rmsBins ? 'rgba(255, 130, 8, 0.42)' : '#ff8208';
    const rmsHot = '#ff8208';

    if (hasSelection && selEnd > 0 && selStart < count) {
      drawRange(0, selStart, peakBase, rmsBase);
      drawRange(selStart, selEnd, peakHot, rmsHot);
      drawRange(selEnd, count, peakBase, rmsBase);
    } else {
      drawRange(0, count, peakBase, rmsBase);
    }
  }, [audio, startMs, endMs, from, to, width, height, expanded]);

  return (
    <div className={styles.peaks} data-studio-wave ref={peaks}>
      {audio && !error ? <canvas ref={canvas} aria-hidden="true" /> : (
        <div className={styles.notice} role="status">
          {error ? (
            <>
              <span>{error}</span>
              {!coarse && <Tool icon={RotateCw} label="ลองโหลดคลื่นเสียงอีกครั้ง" onClick={() => setResult(null)} />}
            </>
          ) : (
            <><Loader2 className={styles.spinner} size={15} aria-hidden="true" />กำลังโหลดคลื่นเสียง</>
          )}
        </div>
      )}
      {overlaps(selection, view) && <div className={styles.range} style={position(selection, view)} />}
    </div>
  );
}

function ComparisonTrack({ cues, view, label }) {
  return (
    <div className={styles.comparison} role="group" aria-label={label}>
      {cues.map((cue, index) => {
        if (!overlaps(cue, view)) return null;
        const { style, clipLeft, clipRight } = clipLayout(cue, view);
        return (
          <div
            key={index}
            className={styles.clip}
            style={style}
            data-clip-left={clipLeft}
            data-clip-right={clipRight}
            title={label + ' · ' + cue.text}
          >
            <span>{cue.text}</span>
          </div>
        );
      })}
    </div>
  );
}

// At whole-film scale most cues are narrower than a glyph. Paint the entire
// track in one canvas and jump back to a readable scale at the clicked time.
function CompactTrack({ cues, view, width, label, selectedIndex, onInspect }) {
  const ref = useRef(null);
  const { startMs, spanMs } = view;
  useEffect(() => {
    if (!width) return;
    const canvas = ref.current;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const draw = (cue, color, minWidth) => {
      const left = (cue.startMs - startMs) * width / spanMs;
      const size = (cue.endMs - cue.startMs) * width / spanMs;
      if (left > width || left + size < 0) return;
      ctx.fillStyle = color;
      ctx.fillRect(left, 2, Math.max(minWidth, size - Math.min(1, size / 4)), canvas.clientHeight - 4);
    };
    for (const cue of cues) draw(cue, selectedIndex === undefined ? '#5583a0' : '#82858b', 0.7);
    if (cues[selectedIndex]) draw(cues[selectedIndex], '#ff8100', 3);
  }, [cues, selectedIndex, startMs, spanMs, width]);

  return (
    <button className={styles.compact} type="button" aria-label={'ขยายช่วงเวลาในแทร็ก ' + label}
      title="คลิกเพื่อขยายและแก้ซับช่วงนี้"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const fraction = event.detail ? (event.clientX - rect.left) / rect.width : 0.5;
        onInspect(Math.round(startMs + spanMs * fraction));
      }}>
      <canvas ref={ref} />
    </button>
  );
}

const shortcuts = [
  ['Space / K', 'เล่นหรือหยุด'], ['← →', 'ขยับ 0.1 วินาที'],
  ['Shift + ← →', 'ขยับ 1 วินาที'], ['↑ ↓', 'ประโยคก่อนหน้า / ถัดไป'],
  ['Home / End', 'ต้นคลิป / ท้ายคลิป'], ['L', 'วนประโยคที่เลือก'],
  ['Delete / Backspace', 'ลบประโยคที่เลือก'], ['M', 'เปิดหรือปิดเสียง'],
  ['ล้อเมาส์', 'เลื่อนไทม์ไลน์'], ['ลากซับ / ขอบซับ', 'ย้ายข้ามช่วงเวลา / ปรับความยาว (กด Alt ปิดแม่เหล็กชั่วคราว)'],
  ['Ctrl / ⌘ + ล้อเมาส์', 'ซูมตรงตำแหน่งเมาส์'], ['+ / −', 'ซูมเข้า / ออก'],
  ['PgUp / PgDn', 'เลื่อนครึ่งหน้าจอ'], ['F', 'ดูทั้งคลิป / กลับไปแก้ไข'],
  ['?', 'ดูคีย์ลัด'], ['Esc', 'ปิดคีย์ลัดหรือออกจากเต็มจอ'],
];

function ShortcutHelp({ dialogRef }) {
  return (
    <dialog ref={dialogRef} className={styles.help} aria-label="คีย์ลัดไทม์ไลน์"
      onClick={event => { if (event.target === dialogRef.current) dialogRef.current.close(); }}>
      <div>
        <header><Keyboard size={18}/> คีย์ลัดไทม์ไลน์
          <Tool icon={X} label="ปิดคีย์ลัด" onClick={() => dialogRef.current.close()} />
        </header>
        <dl>{shortcuts.map(([key, description]) => (
          <div key={key}><dt>{description}</dt><dd><kbd>{key}</kbd></dd></div>
        ))}</dl>
      </div>
    </dialog>
  );
}

function PreviewQuality({ quality, onChange }) {
  const { levels = [], current = -1, selected = -1, height, width } = quality || {};
  const resolution = levels.find(level => level.index === current)?.label
    || (height ? Math.min(width || height, height) + 'p' : '');
  const chosen = levels.find(level => level.index === selected);
  const auto = resolution ? 'อัตโนมัติ · ' + resolution : 'อัตโนมัติ';
  const title = levels.length ? chosen?.label || auto : resolution || 'รอข้อมูลวิดีโอ';
  const options = useMemo(() => (
    levels.length
      ? [{ value: -1, label: auto }, ...levels.map(level => ({ value: level.index, label: level.label }))]
      : [{ value: -1, label: title }]
  ), [levels, auto, title]);
  return (
    <Select
      size="compact"
      className={styles.quality}
      ariaLabel="ความชัดวิดีโอ"
      title={'ความชัดวิดีโอ · ' + title}
      icon={<Monitor size={14} aria-hidden="true" className={styles.qualityIcon} />}
      value={chosen?.index ?? -1}
      disabled={!levels.length}
      options={options}
      displayValue={
        <>
          <span>{chosen?.label || (levels.length ? 'Auto' : resolution || '—')}</span>
          {!chosen && !!levels.length && resolution && <span className={styles.autoQuality}>{resolution}</span>}
        </>
      }
      onChange={value => onChange(Number(value))}
    />
  );
}

export default function SubtitleWaveform({
  videoId, durationMs, cues, comparisonCues, selectedIndex, currentMs, isPlaying, isLoading,
  expanded, loop, syncTracks = true, onToggleSyncTracks, onToggleLoop, onTogglePlay, onSeek, onSelect, onDelete, onTrim,
  seekId, volume, onVolumeChange, quality, onQualityChange,
  trackLabel = 'แทร็กที่เลือก', comparisonLabel = 'อีกภาษา',
}) {
  const board = useRef(null);
  const timeline = useRef(null);
  const help = useRef(null);
  const lastVolume = useRef(0.8);
  const previousSpan = useRef(16000);
  const movedClipRef = useRef(false);
  const [width, setWidth] = useState(0);
  const [compare, setCompare] = useState(false);
  const [snap, setSnap] = useState(true);
  const [drag, setDrag] = useState(null);
  const [scrub, setScrub] = useState(null);
  const duration = durationMs || Math.max(16000, currentMs + 2000, (cues.at(-1)?.endMs || 0) + 2000);
  const [nav, setNav] = useState(() => ({
    view: timelineWindow(currentMs, expanded ? 0.5 : 1, duration), following: true, seekId,
  }));
  const maxSpan = expanded ? duration : Math.min(64000, duration);
  const overview = useSubtitleOverview(videoId, duration, expanded);
  const following = nav.following || nav.seekId !== seekId;
  const bounded = nav.view.endMs > duration || nav.view.spanMs > maxSpan
    ? timelineViewport(nav.view.startMs, Math.min(nav.view.spanMs, maxSpan), duration) : nav.view;
  const view = following && !drag && !scrub ? followPlayhead(bounded, currentMs, duration, isPlaying) : bounded;
  const { startMs, endMs, spanMs } = view;
  if (startMs !== nav.view.startMs || spanMs !== nav.view.spanMs || nav.seekId !== seekId) {
    setNav({ view, following, seekId });
  }
  if (drag && (!cues[drag.index] || (drag.mode !== 'move' && drag.index !== selectedIndex))) setDrag(null);

  const applyDrag = (cue, state) => (
    state.mode === 'move'
      ? { ...cue, startMs: state.value, endMs: state.value + state.length }
      : { ...cue, [state.edge]: state.value }
  );
  const selected = cues[selectedIndex];
  const activeDrag = drag && (drag.mode !== 'move' || drag.moved) ? drag : null;
  const preview = activeDrag ? applyDrag(cues[activeDrag.index], activeDrag) : selected;
  const activeIndex = activeDrag ? activeDrag.index : selectedIndex;
  const time = scrub?.ms ?? currentMs;
  const canCompare = expanded && comparisonCues?.length > 0;
  const liveComparisonCues = useMemo(() => {
    if (!canCompare || !syncTracks || !activeDrag || !preview) return comparisonCues;
    return syncPartnerCueTiming(comparisonCues, cues[activeDrag.index], preview, duration) || comparisonCues;
  }, [canCompare, syncTracks, activeDrag, preview, comparisonCues, cues, duration]);
  const compact = expanded && width > 0 && spanMs / width > 125;
  const visible = time >= startMs && time <= endMs;
  const zoom = Math.min(16000, duration) / spanMs;

  useEffect(() => {
    const el = timeline.current;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Preview a held scrub without requesting a new HLS segment on every pixel.
  const previewScrub = useEffectEvent(ms => {
    if (ms !== currentMs) onSeek(ms, false);
  });
  useEffect(() => {
    if (!scrub) return;
    const timer = setTimeout(() => previewScrub(scrub.ms), 100);
    return () => clearTimeout(timer);
  }, [scrub]);

  function pan(start) {
    setNav({ view: timelineViewport(start, spanMs, duration), following: false, seekId });
  }

  function locate(ms = currentMs, span = spanMs) {
    setNav({ view: timelineViewport(ms - span / 4, span, duration), following: true, seekId });
  }

  function zoomBy(factor, fraction) {
    const focus = fraction ?? (visible ? (time - startMs) / spanMs : 0.5);
    setNav(prev => {
      const next = zoomViewport(prev.view, factor, focus, duration, maxSpan);
      const follow = prev.following && currentMs >= next.startMs && currentMs <= next.endMs;
      return { view: next, following: follow, seekId };
    });
  }

  function fitClip() {
    if (spanMs === duration) {
      locate(currentMs, Math.min(previousSpan.current, duration / 2));
    } else {
      previousSpan.current = spanMs;
      locate(currentMs, duration);
    }
  }

  function inspect(ms) {
    locate(ms, Math.min(16000, duration));
    onSeek(ms);
  }

  function mute() {
    if (volume) lastVolume.current = volume;
    onVolumeChange(volume ? 0 : lastVolume.current);
  }

  function page(direction) {
    pan(startMs + direction * spanMs / 2);
  }

  const wheel = useEffectEvent(event => {
    if (help.current?.open || drag || scrub || !width || event.defaultPrevented || event.target.closest?.('dialog, [role="listbox"]')) return;
    const zooming = event.ctrlKey || event.metaKey;
    if (!expanded && !zooming && !event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
    const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unit;
    if (!delta) return;
    event.preventDefault();
    if (zooming) {
      const rect = timeline.current.getBoundingClientRect();
      zoomBy(2 ** (-Math.max(-240, Math.min(delta, 240)) / 220), (event.clientX - rect.left) / rect.width);
    } else {
      const offset = delta * spanMs / width * (event.shiftKey ? 3 : 1);
      setNav(prev => ({
        view: timelineViewport(prev.view.startMs + offset, spanMs, duration), following: false, seekId,
      }));
    }
  });

  const runShortcut = useEffectEvent((event, keyboardFocus) => {
    if (help.current?.open || drag || scrub || event.target.closest?.('dialog, [role="separator"]')) return;
    const action = subtitleShortcut(event, keyboardFocus);
    if (!action) return;
    event.preventDefault();
    if (!keyboardFocus && document.activeElement !== timeline.current && document.activeElement?.closest?.('button, [role="button"]')) {
      timeline.current?.focus({ preventScroll: true });
    }
    switch (action) {
      case 'play': onTogglePlay(); break;
      case 'mute': mute(); break;
      case 'previous': if (selectedIndex > 0) onSelect(selectedIndex - 1); break;
      case 'next': if (selectedIndex < cues.length - 1) onSelect(selectedIndex + 1); break;
      case 'loop': if (selected) onToggleLoop(); break;
      case 'delete': if (selected && onDelete) onDelete(); break;
      case 'start': onSeek(0); break;
      case 'end': onSeek(duration, false); break;
      case 'back': case 'forward': case 'backSecond': case 'forwardSecond': {
        const step = action.endsWith('Second') ? 1000 : 100;
        onSeek(Math.min(duration, Math.max(0, currentMs + (action.startsWith('back') ? -step : step))));
        break;
      }
      case 'panLeft': page(-1); break;
      case 'panRight': page(1); break;
      case 'zoomIn': zoomBy(2); break;
      case 'zoomOut': zoomBy(0.5); break;
      case 'fit': fitClip(); break;
      case 'help': help.current.showModal(); break;
    }
  });

  useEffect(() => {
    const el = board.current;
    const onWheel = event => wheel(event);
    let keyboardFocus = false;
    const onPointer = () => { keyboardFocus = false; };
    function onKey(event) {
      if (event.key === 'Tab') keyboardFocus = true;
      runShortcut(event, keyboardFocus);
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    if (expanded) {
      document.addEventListener('keydown', onKey);
      document.addEventListener('pointerdown', onPointer, true);
    }
    return () => {
      el.removeEventListener('wheel', onWheel);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [expanded]);

  function collectSnapTargets(excludeIndex) {
    const points = [0, duration, Math.round(time)];
    for (let i = 0; i < cues.length; i++) {
      if (i === excludeIndex) continue;
      points.push(cues[i].startMs, cues[i].endMs);
    }
    if (comparisonCues?.length) {
      for (const other of comparisonCues) points.push(other.startMs, other.endMs);
    }
    return points;
  }

  function grip(edge) {
    const value = preview[edge];
    if (value < startMs || value > endMs) return null;
    const bounds = trimBounds(cues, selectedIndex, edge, duration);
    if (!bounds) return null;
    const title = (edge === 'startMs' ? 'เวลาเริ่ม' : 'เวลาจบ') + 'ประโยค #' + (selectedIndex + 1);
    function pointerTrim(event) {
      const delta = (event.clientX - drag.x) / width * spanMs;
      // Keep the captured grip mounted if a long cue extends beyond the view.
      const min = Math.max(bounds.min, startMs + (edge === 'endMs' ? 1 : 0));
      const max = Math.min(bounds.max, endMs - (edge === 'startMs' ? 1 : 0));
      if (min > max) return { value: drag.original, snapMs: null };
      const raw = drag.original + delta;
      if (snap && !event.altKey) {
        const thresholdMs = Math.max(25, (9 / width) * spanMs);
        const hit = snapEdge(raw, collectSnapTargets(selectedIndex), thresholdMs);
        if (hit.snapped !== null && hit.value >= min && hit.value <= max) {
          return { value: hit.value, snapMs: hit.snapped };
        }
      }
      return { value: trimPosition(raw, { min, max }), snapMs: null };
    }
    function commit(ms) {
      if (ms === selected[edge]) return;
      const cue = { ...selected, [edge]: ms };
      onTrim(selectedIndex, cue.startMs, cue.endMs);
    }
    return (
      <div
        className={styles.grip}
        role="slider" tabIndex={0}
        aria-label={title} title={title + ' · ใช้ ← → ปรับ 100 ms หรือกด Shift ค้างเพื่อปรับ 10 ms'}
        aria-valuenow={value} aria-valuetext={clock(value)}
        aria-valuemin={bounds.min} aria-valuemax={bounds.max}
        onPointerDown={event => {
          if (event.button !== 0 || drag || !width) return;
          if (isPlaying) onTogglePlay();
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ edge, value, original: value, index: selectedIndex, x: event.clientX, id: event.pointerId, snapMs: null });
        }}
        onPointerMove={event => {
          if (event.pointerId !== drag?.id) return;
          const next = pointerTrim(event);
          setDrag({ ...drag, value: next.value, snapMs: next.snapMs });
        }}
        onPointerUp={event => {
          if (event.pointerId !== drag?.id) return;
          if (event.clientX !== drag.x && selectedIndex === drag.index) commit(pointerTrim(event).value);
          setDrag(null);
          timeline.current.focus({ preventScroll: true });
        }}
        onLostPointerCapture={() => setDrag(null)}
        onKeyDown={event => {
          const step = event.shiftKey ? 10 : 100;
          const next = { ArrowLeft: value - step, ArrowRight: value + step, Home: bounds.min, End: bounds.max };
          if (next[event.key] === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          if (isPlaying) onTogglePlay();
          commit(trimPosition(next[event.key], bounds));
        }}
      />
    );
  }

  const zoomLabel = spanMs === duration ? 'ทั้งคลิป' : (zoom < 0.1 ? '<0.1' : Number(zoom.toFixed(2))) + '×';
  const hasSelection = Boolean(preview);
  return (
    <section
      ref={board}
      className={styles.board}
      data-expanded={!!expanded}
      aria-label="คลื่นเสียงและไทม์ไลน์คำบรรยาย"
      onContextMenu={event => {
        if (event.target.closest?.('input:not([type="range"]), textarea')) return;
        event.preventDefault();
      }}
    >
      <div className={styles.toolbar}>
        <div className={styles.transport}>
          <Tool icon={SkipBack} label="ประโยคก่อนหน้า" keys={expanded && '↑'} disabled={selectedIndex <= 0} onClick={() => onSelect(selectedIndex - 1)} />
          <Tool icon={isLoading ? Loader2 : isPlaying ? Pause : Play}
            className={styles.play} label={isLoading ? 'กำลังโหลด' : isPlaying ? 'หยุดชั่วคราว' : 'เล่นตัวอย่าง'}
            keys={expanded && 'Space'} aria-busy={isLoading} disabled={isLoading} onClick={onTogglePlay} />
          <Tool icon={SkipForward} label="ประโยคถัดไป" keys={expanded && '↓'} disabled={selectedIndex >= cues.length - 1} onClick={() => onSelect(selectedIndex + 1)} />
          <b className={styles.clock}>{clock(time)}</b>
          {expanded && <>
            <span className={styles.duration}>/ {clock(duration).slice(0, -4)}</span>
            <SubtitleVolume volume={volume} onToggleMute={mute} onVolumeChange={onVolumeChange}
              onScrubEnd={() => timeline.current.focus({ preventScroll: true })} />
            <PreviewQuality quality={quality} onChange={index => {
              onQualityChange(index);
              timeline.current.focus({ preventScroll: true });
            }} />
          </>}
        </div>
        {expanded && hasSelection && <span className={styles.readout}>
          <AudioLines size={15}/> #{activeIndex + 1} · {clock(preview.startMs)} – {clock(preview.endMs)}
        </span>}
        <div className={styles.tools}>
          {expanded && <Tool icon={Keyboard} label="คีย์ลัดไทม์ไลน์" keys="?" aria-haspopup="dialog" onClick={() => help.current.showModal()} />}
          {canCompare && <Tool icon={Layers} label={'เทียบกับ ' + comparisonLabel} aria-pressed={compare} onClick={() => setCompare(!compare)} />}
          {canCompare && onToggleSyncTracks && (
            <Tool
              icon={Link2}
              label={syncTracks ? 'ซิงก์เวลากับแทร็กอื่น (เปิดอยู่)' : 'ซิงก์เวลากับแทร็กอื่น (ปิดอยู่)'}
              aria-pressed={syncTracks}
              onClick={onToggleSyncTracks}
            />
          )}
          <Tool
            icon={Magnet}
            label={snap ? 'แม่เหล็กดูดขอบ (เปิดอยู่ · กด Alt ค้างเพื่อปิดชั่วคราว)' : 'แม่เหล็กดูดขอบ (ปิดอยู่)'}
            aria-pressed={snap}
            onClick={() => setSnap(prev => !prev)}
          />
          {onDelete && <Tool icon={Trash2} className={styles.danger} label="ลบประโยคที่เลือก" keys={expanded && 'Delete'} disabled={!selected} onClick={onDelete} />}
          <Tool icon={Repeat1} label="วนประโยคที่เลือก" keys={expanded && 'L'} disabled={!selected} aria-pressed={loop} onClick={onToggleLoop} />
          {expanded && <>
            <Tool icon={LocateFixed} label="กลับไปที่หัวอ่านและเลื่อนตาม" aria-pressed={following} onClick={() => locate()} />
            <Tool icon={ScanLine} label={spanMs === duration ? 'ขยายช่วงแก้ไข' : 'แสดงทั้งคลิป'} keys="F" aria-pressed={spanMs === duration} onClick={fitClip} />
          </>}
          <Tool icon={ZoomOut} label="ย่อไทม์ไลน์" keys={expanded && '−'} disabled={spanMs >= maxSpan} onClick={() => zoomBy(0.5)} />
          <span title={'ช่วงที่แสดง ' + (spanMs / 1000).toFixed(2) + ' วินาที'}>{zoomLabel}</span>
          <Tool icon={ZoomIn} label="ขยายไทม์ไลน์" keys={expanded && '+'} disabled={spanMs <= 250} onClick={() => zoomBy(2)} />
        </div>
      </div>

      <div className={styles.timeline} ref={timeline} tabIndex={-1}>
        <div className={styles.scrubber}>
          <Ruler view={view} width={width} />
          <WaveCanvas videoId={videoId} durationMs={duration} view={view} width={width} expanded={expanded} selection={preview} overview={overview} />
          <input
            type="range" aria-label="เลือกเวลาในคลื่นเสียง" aria-valuetext={clock(time)}
            min={startMs} max={endMs} step={1} value={Math.min(endMs, Math.max(startMs, time))}
            onPointerDown={event => {
              if (event.button !== 0) return;
              if (isPlaying) onTogglePlay();
              setScrub({ ms: time, resume: isPlaying });
            }}
            onChange={event => {
              const ms = event.target.valueAsNumber;
              if (!scrub) onSeek(ms);
              else setScrub({ ...scrub, ms });
            }}
            onPointerUp={event => {
              if (!scrub) return;
              onSeek(event.currentTarget.valueAsNumber, scrub.resume);
              setScrub(null);
              timeline.current.focus({ preventScroll: true });
            }}
            onPointerCancel={() => {
              if (scrub?.resume) onTogglePlay();
              setScrub(null);
            }}
            onBlur={() => setScrub(null)}
          />
        </div>
        {canCompare && compare && (compact
          ? <CompactTrack cues={liveComparisonCues} view={view} label={comparisonLabel} width={width} onInspect={inspect} />
          : <ComparisonTrack cues={liveComparisonCues} view={view} label={comparisonLabel} />)}
        {compact ? <CompactTrack cues={cues} view={view} width={width} label={trackLabel} onInspect={inspect} selectedIndex={selectedIndex} />
          : <div className={styles.track} role="group" aria-label={trackLabel}>
          {cues.map((cue, index) => {
            const active = selectedIndex === index;
            const draggingClip = drag?.mode === 'move' && drag.index === index;
            const clip = drag && drag.index === index ? applyDrag(cue, drag) : cue;
            if (!overlaps(clip, view)) return null;
            const { style, clipLeft, clipRight } = clipLayout(clip, view);
            const fullPx = (clip.endMs - clip.startMs) / spanMs * width;
            const textPx = fullPx - (active ? 22 : 0);
            const label = '#' + (index + 1) + ' · ' + clip.text;
            function movePointerState(event, state) {
              const delta = (event.clientX - state.x) / width * spanMs;
              const maxStart = Math.max(0, duration - state.length);
              const min = Math.max(0, startMs - state.length + 10);
              const max = Math.min(maxStart, endMs - 10);
              if (min > max) return { value: state.original, snapMs: null, overlapping: false };
              const raw = state.original + delta;
              let nextStart = trimPosition(raw, { min, max });
              let snapMs = null;
              if (snap && !event.altKey) {
                const thresholdMs = Math.max(25, (9 / width) * spanMs);
                const hit = snapMoveRange(raw, state.length, collectSnapTargets(index), thresholdMs);
                if (hit.snapped !== null && hit.startMs >= min && hit.startMs <= max) {
                  nextStart = hit.startMs;
                  snapMs = hit.snapped;
                }
              }
              return {
                value: nextStart,
                snapMs,
                overlapping: hasCueOverlap(cues, index, nextStart, nextStart + state.length),
              };
            }
            return (
              <div
                className={styles.clip}
                key={index}
                style={style}
                data-selected={active}
                data-clip-left={clipLeft}
                data-clip-right={clipRight}
                data-dragging={draggingClip && drag.moved ? 'true' : undefined}
                data-overlap={draggingClip && drag.moved && drag.overlapping ? 'true' : undefined}
              >
                {active && grip('startMs')}
                <button
                  type="button"
                  title={label + ' · ลากเพื่อย้ายเวลา (ข้ามซับอื่นได้)'}
                  aria-label={label}
                  aria-current={active}
                  onPointerDown={event => {
                    if (event.button !== 0 || drag || !width) return;
                    const length = cue.endMs - cue.startMs;
                    if (length <= 0) return;
                    movedClipRef.current = false;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDrag({
                      mode: 'move',
                      index,
                      value: cue.startMs,
                      original: cue.startMs,
                      length,
                      x: event.clientX,
                      id: event.pointerId,
                      moved: false,
                      snapMs: null,
                      overlapping: false,
                    });
                  }}
                  onPointerMove={event => {
                    if (!draggingClip || event.pointerId !== drag.id) return;
                    const moved = drag.moved || Math.abs(event.clientX - drag.x) >= 4;
                    if (!moved) return;
                    if (!drag.moved && isPlaying) onTogglePlay();
                    const next = movePointerState(event, drag);
                    setDrag({ ...drag, moved: true, value: next.value, snapMs: next.snapMs, overlapping: next.overlapping });
                  }}
                  onPointerUp={event => {
                    if (!draggingClip || event.pointerId !== drag.id) return;
                    if (drag.moved) {
                      movedClipRef.current = true;
                      setTimeout(() => { movedClipRef.current = false; }, 0);
                      const next = movePointerState(event, drag);
                      const resolved = resolveFreeMove(cues, index, next.value, drag.length, duration);
                      setDrag(null);
                      if (resolved && resolved.startMs !== drag.original) {
                        onTrim(index, resolved.startMs, resolved.endMs);
                      } else if (!active) {
                        onSelect(index);
                      }
                      timeline.current.focus({ preventScroll: true });
                    } else {
                      setDrag(null);
                    }
                  }}
                  onPointerCancel={() => {
                    if (draggingClip) setDrag(null);
                  }}
                  onLostPointerCapture={() => {
                    if (draggingClip) setDrag(null);
                  }}
                  onClick={() => {
                    if (movedClipRef.current) {
                      movedClipRef.current = false;
                      return;
                    }
                    onSelect(index);
                  }}
                >
                  {textPx < 42 ? '#' + (index + 1) : clip.text}
                </button>
                {active && grip('endMs')}
              </div>
            );
          })}
        </div>}
        {visible && <div className={styles.cursor} style={{ left: percent(time, view) + '%' }} />}
        {drag?.snapMs != null && drag.snapMs >= startMs && drag.snapMs <= endMs && (
          <div className={styles.snapLine} style={{ left: percent(drag.snapMs, view) + '%' }} aria-hidden="true" />
        )}
      </div>
      {expanded ? (
        <div className={styles.navigator}>
          <SubtitleOverview overview={overview} durationMs={duration} cues={cues} currentMs={time}
            startMs={startMs} endMs={endMs} onPan={pan} onSeek={onSeek} />
          {overview.error
            ? <button type="button" className={styles.retry} onClick={overview.retry} title={overview.error}>
                <RotateCw size={12} /> โหลดภาพรวมอีกครั้ง
              </button>
            : overview.progress < 1 && (
              <span className={styles.progress}>กำลังโหลดคลื่นเสียงทั้งคลิป {Math.floor(overview.progress * 100)}%</span>
            )}
          <ShortcutHelp dialogRef={help} />
        </div>
      ) : (
        <div className={styles.footer}>
          <span>
            <AudioLines size={14} aria-hidden="true" />
            {preview ? '#' + (selectedIndex + 1) + ' · ' + clock(preview.startMs) + ' – ' + clock(preview.endMs) : 'คลื่นเสียง'}
          </span>
          <div>
            <Tool icon={ChevronLeft} label="เลื่อนช่วงเวลาก่อนหน้า" disabled={startMs <= 0} onClick={() => page(-1)} />
            <span>{clock(startMs).slice(0, -4)} – {clock(endMs).slice(0, -4)}</span>
            <Tool icon={ChevronRight} label="เลื่อนช่วงเวลาถัดไป" disabled={endMs >= duration} onClick={() => page(1)} />
          </div>
        </div>
      )}
    </section>
  );
}
