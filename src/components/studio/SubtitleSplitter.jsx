'use client';

import { useLayoutEffect, useRef } from 'react';
import { resolveSplitSize, subtitleSplitBounds } from '@/lib/subtitleLayout.mjs';
import styles from './SubtitleWorkspace.module.css';

const splitters = {
  columns: ['ปรับความกว้างรายการซับและวิดีโอ', '--studio-panel-width'],
  preview: ['ปรับความสูงวิดีโอ', '--studio-preview-height'],
  timeline: ['ปรับความสูงไทม์ไลน์', '--studio-wave-height'],
  inspector: ['ปรับขนาดช่องแก้ไขซับและรายการซับ', '--studio-inspector-height'],
};

function readSize(key) {
  try { return Number(window.localStorage.getItem(key)); } catch { return null; }
}

export default function SubtitleSplitter({ kind, className }) {
  const handle = useRef(null);
  const controls = useRef(null);
  const drag = useRef(null);

  useLayoutEffect(() => {
    const el = handle.current;
    const root = el.closest('[role="dialog"]');
    const panel = root.querySelector('[data-studio-panel]');
    const tracks = root.querySelector('[data-studio-tracks]');
    const board = root.querySelector('[data-studio-board]');
    const wave = root.querySelector('[data-studio-wave]');
    const media = window.matchMedia('(max-width: 760px)');
    let key, variable, preference, limits, ratioWidth;

    // Only the layout variables and separator attributes change during a drag.
    // React keeps the media element, timeline and text drafts mounted.
    function paint(size) {
      const value = Math.round(Math.max(limits.min, Math.min(limits.max, size)));
      controls.current.value = value;
      root.style.setProperty(variable, value + 'px');
      el.setAttribute('aria-valuenow', value);
      el.setAttribute('aria-valuetext', value + ' พิกเซล');
    }

    function measure() {
      const stacked = media.matches;
      const mode = stacked && kind === 'columns' ? 'preview' : kind;
      const nextKey = 'tubelock:subtitle-layout:v1:' + (stacked ? 'mobile:' : 'desktop:') + kind;
      if (key !== nextKey) {
        if (variable) root.style.removeProperty(variable);
        key = nextKey;
        preference = readSize(key);
        variable = splitters[mode][1];
        el.setAttribute('aria-label', splitters[mode][0]);
        el.setAttribute('aria-orientation', mode === 'columns' ? 'vertical' : 'horizontal');
        drag.current = null;
        delete el.dataset.dragging;
      }
      let available = root.clientHeight;
      if (!stacked) {
        if (kind === 'columns') {
          const style = getComputedStyle(root);
          available = root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - el.offsetWidth;
        } else if (kind === 'timeline') {
          // Exclude toolbar, ruler, optional comparison lane and overview.
          available = panel.offsetHeight + wave.offsetHeight - Math.max(0, root.scrollHeight - root.clientHeight);
        } else {
          available = panel.clientHeight - tracks.offsetHeight - parseFloat(getComputedStyle(tracks).marginBottom) - el.offsetHeight;
        }
      }
      ratioWidth = mode === 'columns' ? available : 0;
      limits = subtitleSplitBounds(kind, stacked, available);
      el.setAttribute('aria-valuemin', limits.min);
      el.setAttribute('aria-valuemax', limits.max);
      const horizontal = mode !== 'columns';
      controls.current = {
        horizontal, sign: stacked || !horizontal ? 1 : -1, limits, paint,
        save(reset = false) {
          preference = reset ? null : controls.current.value / (ratioWidth || 1);
          if (reset) paint(limits.initial);
          try {
            if (reset) window.localStorage.removeItem(key);
            else window.localStorage.setItem(key, String(preference));
          } catch { /* Resizing remains available with storage disabled. */ }
        },
      };
      paint(drag.current ? drag.current.size : resolveSplitSize(limits, preference, ratioWidth));
    }

    measure();
    const observer = new ResizeObserver(measure);
    for (const target of [root, panel, tracks, board]) observer.observe(target);
    media.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', measure);
      root.style.removeProperty(variable);
    };
  }, [kind]);

  function start(event) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const { horizontal, value } = controls.current;
    drag.current = { id: event.pointerId, origin: horizontal ? event.clientY : event.clientX, start: value, size: value };
    event.currentTarget.dataset.dragging = 'true';
  }

  function move(event) {
    const point = drag.current;
    if (!point || event.pointerId !== point.id) return;
    const model = controls.current;
    const delta = (model.horizontal ? event.clientY : event.clientX) - point.origin;
    model.paint(point.start + delta * model.sign);
    point.size = model.value;
  }

  function stop(event) {
    const point = drag.current;
    if (!point || event.pointerId !== point.id) return;
    if (event.type === 'pointerup') move(event);
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (event.type === 'pointercancel') controls.current.paint(point.start);
    else if (point.size !== point.start) controls.current.save();
  }

  function keyDown(event) {
    const model = controls.current;
    const step = (event.shiftKey ? 1 : 12) * model.sign;
    const delta = model.horizontal ? { ArrowUp: -step, ArrowDown: step } : { ArrowLeft: -step, ArrowRight: step };
    const key = event.key;
    if (!(key in delta) && !['Home', 'End', 'Enter'].includes(key)) return;
    event.preventDefault();
    if (key === 'Enter') return model.save(true);
    model.paint(key === 'Home' ? model.limits.min : key === 'End' ? model.limits.max : model.value + delta[key]);
    model.save();
  }

  return (
    <div ref={handle} role="separator" tabIndex={0} data-split={kind}
      className={styles.splitter + ' ' + className}
      title="ลากเพื่อปรับขนาด · ดับเบิลคลิกหรือกด Enter เพื่อคืนค่าเริ่มต้น"
      onPointerDown={start} onPointerMove={move} onPointerUp={stop}
      onPointerCancel={stop} onLostPointerCapture={stop}
      onDoubleClick={() => controls.current.save(true)} onKeyDown={keyDown}
    />
  );
}
