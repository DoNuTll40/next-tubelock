'use client';

import { useRef, useState } from 'react';

const KEYBOARD_STEP = 24;

export default function HorizontalSplitter({
  value,
  min = 260,
  max = 720,
  minPrimary = 420,
  maxRatio = 0.55,
  containerRef,
  secondaryRef,
  onChange,
  onReset,
  onDraggingChange,
  ariaLabel = 'ปรับขนาดแถบด้านข้าง',
  title = 'ลากเพื่อปรับขนาด · ดับเบิลคลิกเพื่อคืนค่าเริ่มต้น',
  disabled = false,
}) {
  const [dragging, setDragging] = useState(false);
  const dragState = useRef(null);

  function getBounds() {
    const containerWidth = containerRef?.current?.getBoundingClientRect().width || window.innerWidth;
    const dynamicMax = Math.min(max, Math.floor(containerWidth * maxRatio), Math.floor(containerWidth - minPrimary));
    const clampedMax = Math.max(min, dynamicMax);
    return { min, max: clampedMax };
  }

  function clampWidth(nextWidth) {
    const bounds = getBounds();
    return Math.round(Math.min(bounds.max, Math.max(bounds.min, nextWidth)));
  }

  function currentWidth() {
    if (typeof value === 'number') return value;
    return Math.round(secondaryRef?.current?.getBoundingClientRect().width || min);
  }

  function handlePointerDown(event) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startWidth = currentWidth();
    dragState.current = { pointerId: event.pointerId, startX: event.clientX, startWidth };
    setDragging(true);
    onDraggingChange?.(true);
  }

  function handlePointerMove(event) {
    const state = dragState.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const delta = state.startX - event.clientX;
    onChange(clampWidth(state.startWidth + delta));
  }

  function finishDrag(event) {
    const state = dragState.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragState.current = null;
    setDragging(false);
    onDraggingChange?.(false);
  }

  function handleKeyDown(event) {
    if (disabled) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(clampWidth(currentWidth() + KEYBOARD_STEP));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(clampWidth(currentWidth() - KEYBOARD_STEP));
    } else if (event.key === 'Home' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onReset();
    }
  }

  return (
    <div
      role="separator"
      tabIndex={disabled ? -1 : 0}
      aria-hidden={disabled || undefined}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={typeof value === 'number' ? value : undefined}
      title={disabled ? undefined : title}
      data-upload-splitter=""
      data-dragging={dragging || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onDoubleClick={event => {
        if (disabled) return;
        event.preventDefault();
        onReset();
      }}
      onKeyDown={handleKeyDown}
    >
      <span data-upload-splitter-grip="" aria-hidden="true" />
    </div>
  );
}
