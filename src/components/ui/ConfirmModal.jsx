'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import gsap from 'gsap';
import { Loader2 } from 'lucide-react';

/**
 * Reusable accessible confirmation modal (portal + GSAP entrance/exit + animated rose-gradient SVG).
 */
export default function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title = 'ยืนยันการดำเนินการ?',
  subtitle = '',
  description = '',
  confirmLabel = 'ยืนยัน',
  cancelLabel = 'ยกเลิก',
  busyLabel = 'กำลังดำเนินการ...',
  isBusy = false,
  error = null,
}) {
  const titleId = useId();
  const doorGradId = useId();
  const arrowGradId = useId();

  const [rendered, setRendered] = useState(isOpen);
  if (isOpen && !rendered) {
    setRendered(true);
  }

  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const iconWrapRef = useRef(null);
  const arrowRef = useRef(null);
  const sparkRefs = useRef([]);
  const hoverTlRef = useRef(null);
  const cancelBtnRef = useRef(null);

  useEffect(() => {
    if (!rendered) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen && !isBusy) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [rendered, isOpen, isBusy, onClose]);

  useEffect(() => {
    if (!rendered) return;
    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    const arrow = arrowRef.current;
    const sparks = sparkRefs.current.filter(Boolean);
    if (!backdrop || !dialog) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (isOpen) {
      if (prefersReduced) {
        gsap.set(backdrop, { opacity: 1 });
        gsap.set(dialog, { opacity: 1, y: 0, scale: 1 });
        gsap.set(sparks, { opacity: 0 });
        cancelBtnRef.current?.focus();
        return;
      }

      const tl = gsap.timeline();
      tl.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.18, ease: 'power2.out' }, 0).fromTo(
        dialog,
        { opacity: 0, y: 12, scale: 0.96 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.24,
          ease: 'power3.out',
          clearProps: 'transform',
        },
        0
      );

      if (arrow) {
        tl.fromTo(
          arrow,
          { x: -3, opacity: 0.6 },
          { x: 2.5, opacity: 1, duration: 0.26, ease: 'back.out(2.2)' },
          0.1
        ).to(arrow, { x: 0, duration: 0.26, ease: 'power2.inOut' }, 0.38);
      }

      if (sparks.length > 0) {
        const drifts = [6, 9, 5];
        const yOffsets = [-5, -1, 4];
        sparks.forEach((spark, i) => {
          tl.fromTo(
            spark,
            { opacity: 0, x: 0, y: 0, scale: 0.45, transformOrigin: 'center' },
            {
              keyframes: [
                { opacity: 0.9, x: drifts[i] * 0.45, y: yOffsets[i] * 0.4, scale: 1, duration: 0.22, ease: 'power2.out' },
                { opacity: 0, x: drifts[i], y: yOffsets[i], scale: 0.3, duration: 0.38, ease: 'power1.in' },
              ],
            },
            0.14 + i * 0.06
          );
        });
      }

      cancelBtnRef.current?.focus();
      return () => {
        tl.kill();
        hoverTlRef.current?.kill();
        hoverTlRef.current = null;
      };
    }

    hoverTlRef.current?.kill();
    hoverTlRef.current = null;

    if (prefersReduced) {
      const done = gsap.delayedCall(0, () => setRendered(false));
      return () => done.kill();
    }

    const exitTl = gsap.timeline({
      onComplete: () => setRendered(false),
    });
    exitTl
      .to(dialog, { opacity: 0, y: 8, scale: 0.97, duration: 0.14, ease: 'power2.in' }, 0)
      .to(backdrop, { opacity: 0, duration: 0.15, ease: 'power2.in' }, 0);

    return () => exitTl.kill();
  }, [isOpen, rendered]);

  const setConfirmHover = (active) => {
    const arrow = arrowRef.current;
    const iconWrap = iconWrapRef.current;
    const sparks = sparkRefs.current.filter(Boolean);
    if (!arrow) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    gsap.killTweensOf(arrow);
    gsap.to(arrow, {
      x: active ? 3.2 : 0,
      duration: active ? 0.22 : 0.24,
      ease: active ? 'back.out(2.2)' : 'power2.out',
    });

    if (iconWrap) {
      gsap.to(iconWrap, { scale: active ? 1.05 : 1, duration: 0.22, ease: 'power2.out' });
    }

    hoverTlRef.current?.kill();
    hoverTlRef.current = null;

    if (active && sparks.length > 0) {
      const drifts = [7, 10, 6];
      const yOffsets = [-5, 0, 4.5];
      const loopTl = gsap.timeline({ repeat: -1 });
      sparks.forEach((spark, i) => {
        loopTl.fromTo(
          spark,
          { opacity: 0, x: 0, y: 0, scale: 0.45, transformOrigin: 'center' },
          {
            keyframes: [
              { opacity: 0.95, x: drifts[i] * 0.4, y: yOffsets[i] * 0.4, scale: 1, duration: 0.28, ease: 'power1.out' },
              { opacity: 0, x: drifts[i], y: yOffsets[i], scale: 0.3, duration: 0.48, ease: 'power1.in' },
            ],
          },
          i * 0.24
        );
      });
      hoverTlRef.current = loopTl;
    } else if (sparks.length > 0) {
      gsap.to(sparks, { opacity: 0, duration: 0.16, ease: 'power1.out' });
    }
  };

  if (!rendered || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[120] bg-black/55 flex items-center justify-center p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (!isBusy) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-white dark:bg-[#181818] rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-[#EFECE6] dark:border-white/10 flex flex-col gap-4 text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3.5">
          <div
            ref={iconWrapRef}
            className="w-12 h-12 rounded-2xl bg-rose-500/10 dark:bg-rose-500/15 border border-rose-500/20 dark:border-rose-400/20 flex items-center justify-center text-rose-500 dark:text-rose-400 shrink-0"
          >
            <svg
              viewBox="0 0 24 24"
              className="pointer-events-none w-6 h-6 overflow-visible"
              style={{
                filter: 'drop-shadow(0 0 3px color-mix(in srgb, currentColor 42%, transparent))',
              }}
              aria-hidden="true"
              focusable="false"
            >
              <defs>
                <linearGradient id={doorGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="currentColor" className="text-rose-400 dark:text-rose-300" />
                  <stop offset="100%" stopColor="currentColor" className="text-rose-600 dark:text-rose-500" />
                </linearGradient>
                <linearGradient id={arrowGradId} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="currentColor" className="text-rose-400 dark:text-rose-200" />
                  <stop offset="100%" stopColor="currentColor" className="text-rose-600 dark:text-rose-400" />
                </linearGradient>
              </defs>

              {/* Spark particles drifting right */}
              <circle
                ref={(el) => { sparkRefs.current[0] = el; }}
                cx="17.5"
                cy="9"
                r="1.05"
                className="fill-rose-400 dark:fill-rose-200 opacity-0"
              />
              <circle
                ref={(el) => { sparkRefs.current[1] = el; }}
                cx="18.5"
                cy="12"
                r="1.25"
                className="fill-rose-300 dark:fill-rose-100 opacity-0"
              />
              <circle
                ref={(el) => { sparkRefs.current[2] = el; }}
                cx="17.5"
                cy="15"
                r="0.95"
                className="fill-rose-500 dark:fill-rose-300 opacity-0"
              />

              {/* Sculpted door frame */}
              <path
                fill={`url(#${doorGradId})`}
                d="M5.5 3A2.5 2.5 0 0 0 3 5.5v13A2.5 2.5 0 0 0 5.5 21H11a1.25 1.25 0 1 0 0-2.5H5.5v-13H11A1.25 1.25 0 1 0 11 3H5.5Z"
              />

              {/* Animated outgoing arrow */}
              <g ref={arrowRef}>
                <path
                  fill={`url(#${arrowGradId})`}
                  d="M15.35 7.3a1.2 1.2 0 0 1 1.7 0l3.9 3.85a1.2 1.2 0 0 1 0 1.7l-3.9 3.85a1.2 1.2 0 1 1-1.7-1.7l1.85-1.8H9.8a1.2 1.2 0 1 1 0-2.4h7.4l-1.85-1.8a1.2 1.2 0 0 1 0-1.7Z"
                />
              </g>
            </svg>
          </div>
          <div className="flex flex-col min-w-0">
            <h3 id={titleId} className="text-base font-bold text-[#0F0F0F] dark:text-[#F1F1F1] leading-tight">
              {title}
            </h3>
            {subtitle && (
              <span className="text-xs text-[#8C857B] dark:text-[#AAAAAA] truncate mt-0.5">
                {subtitle}
              </span>
            )}
          </div>
        </div>

        {description && (
          <p className="text-xs text-[#606060] dark:text-[#AAAAAA] leading-relaxed">
            {description}
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="p-2.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 rounded-xl text-xs text-rose-600 dark:text-rose-400 font-medium"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-[#0F0F0F] dark:text-[#F1F1F1] bg-zinc-100 dark:bg-white/10 hover:bg-zinc-200 dark:hover:bg-white/15 disabled:opacity-50 transition cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={onConfirm}
            onMouseEnter={() => setConfirmHover(true)}
            onMouseLeave={() => setConfirmHover(false)}
            onFocus={() => setConfirmHover(true)}
            onBlur={() => setConfirmHover(false)}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 active:scale-95 disabled:opacity-50 transition flex items-center gap-1.5 cursor-pointer shadow-sm shadow-rose-200 dark:shadow-none"
          >
            {isBusy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{busyLabel}</span>
              </>
            ) : (
              <span>{confirmLabel}</span>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
