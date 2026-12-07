'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import gsap from 'gsap';
import { Loader2, Trash2 } from 'lucide-react';

/**
 * Shared confirmation dialog for permanently deleting a video from DB and OneDrive.
 * Features a layered rose-gradient Trash SVG with GSAP lid & rising-spark choreography.
 */
export default function DeleteVideoModal({
  isOpen,
  onClose,
  onConfirm,
  isDeleting = false,
  deleteError = null,
  videoTitle = '',
}) {
  const titleId = useId();
  const bodyGradId = useId();
  const lidGradId = useId();

  const [rendered, setRendered] = useState(isOpen);
  if (isOpen && !rendered) {
    setRendered(true);
  }

  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const iconWrapRef = useRef(null);
  const lidRef = useRef(null);
  const bodyRef = useRef(null);
  const sparkRefs = useRef([]);
  const hoverSparkTlRef = useRef(null);
  const cancelBtnRef = useRef(null);

  // Escape key & body scroll lock
  useEffect(() => {
    if (!rendered) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen && !isDeleting) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [rendered, isOpen, isDeleting, onClose]);

  // GSAP entrance & exit animations
  useEffect(() => {
    if (!rendered) return;
    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    const lid = lidRef.current;
    const body = bodyRef.current;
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
      tl.fromTo(
        backdrop,
        { opacity: 0 },
        { opacity: 1, duration: 0.18, ease: 'power2.out' },
        0
      ).fromTo(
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

      // Sculpted trash-lid pop + body squash + rising sparks on open
      if (lid && body) {
        tl.fromTo(
          lid,
          { rotate: 0, y: 0, transformOrigin: '84% 100%' },
          { rotate: -26, y: -3, duration: 0.24, ease: 'back.out(2.4)' },
          0.1
        )
          .fromTo(
            body,
            { scaleX: 1.06, scaleY: 0.92, transformOrigin: '50% 100%' },
            { scaleX: 1, scaleY: 1, duration: 0.28, ease: 'elastic.out(1, 0.55)' },
            0.1
          )
          .to(
            lid,
            { rotate: 0, y: 0, duration: 0.3, ease: 'power2.inOut' },
            0.42
          );
      }

      if (sparks.length > 0) {
        const drifts = [-4.5, 1.2, 5];
        sparks.forEach((spark, i) => {
          tl.fromTo(
            spark,
            { opacity: 0, x: 0, y: 2, scale: 0.4, transformOrigin: 'center' },
            {
              keyframes: [
                { opacity: 0.95, x: drifts[i] * 0.35, y: -4.5, scale: 1, duration: 0.22, ease: 'power2.out' },
                { opacity: 0, x: drifts[i], y: -13 - i * 2, scale: 0.3, duration: 0.42, ease: 'power1.in' },
              ],
            },
            0.14 + i * 0.06
          );
        });
      }

      cancelBtnRef.current?.focus();
      return () => {
        tl.kill();
        hoverSparkTlRef.current?.kill();
        hoverSparkTlRef.current = null;
      };
    }

    // Exit animation
    hoverSparkTlRef.current?.kill();
    hoverSparkTlRef.current = null;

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

  // Continuous gentle rising sparks while hovering Confirm Delete or while deleting
  const setDangerEnergy = (active) => {
    const lid = lidRef.current;
    const iconWrap = iconWrapRef.current;
    const sparks = sparkRefs.current.filter(Boolean);
    if (!lid) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    gsap.killTweensOf(lid);
    gsap.to(lid, {
      rotate: active ? -30 : 0,
      y: active ? -3.2 : 0,
      transformOrigin: '84% 100%',
      duration: active ? 0.24 : 0.26,
      ease: active ? 'back.out(2.2)' : 'power2.out',
    });

    if (iconWrap) {
      gsap.to(iconWrap, {
        scale: active ? 1.05 : 1,
        duration: 0.22,
        ease: 'power2.out',
      });
    }

    hoverSparkTlRef.current?.kill();
    hoverSparkTlRef.current = null;

    if (active && sparks.length > 0) {
      const drifts = [-5, 1.5, 5.5];
      const loopTl = gsap.timeline({ repeat: -1 });
      sparks.forEach((spark, i) => {
        loopTl.fromTo(
          spark,
          { opacity: 0, x: 0, y: 2, scale: 0.45, transformOrigin: 'center' },
          {
            keyframes: [
              { opacity: 0.95, x: drifts[i] * 0.3, y: -5, scale: 1, duration: 0.32, ease: 'power1.out' },
              { opacity: 0.7, x: drifts[i] * 0.75, y: -13, scale: 0.75, duration: 0.42, ease: 'none' },
              { opacity: 0, x: drifts[i], y: -19, scale: 0.3, duration: 0.32, ease: 'power1.in' },
            ],
          },
          i * 0.26
        );
      });
      hoverSparkTlRef.current = loopTl;
    } else if (sparks.length > 0) {
      gsap.to(sparks, { opacity: 0, duration: 0.18, ease: 'power1.out' });
    }
  };

  useEffect(() => {
    if (!rendered || !isOpen) return;
    if (isDeleting) {
      setDangerEnergy(true);
    }
    return () => {
      if (isDeleting) {
        hoverSparkTlRef.current?.kill();
        hoverSparkTlRef.current = null;
      }
    };
  }, [isDeleting, isOpen, rendered]);

  if (!rendered || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[120] bg-black/55 flex items-center justify-center p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (!isDeleting) onClose?.();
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
            {/* Layered Rose-Gradient Trash SVG with Glowing Core & Rising Sparks */}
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
                <linearGradient id={bodyGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="currentColor" className="text-rose-400 dark:text-rose-300" />
                  <stop offset="100%" stopColor="currentColor" className="text-rose-600 dark:text-rose-500" />
                </linearGradient>
                <linearGradient id={lidGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="currentColor" className="text-rose-300 dark:text-rose-100" />
                  <stop offset="100%" stopColor="currentColor" className="text-rose-500 dark:text-rose-400" />
                </linearGradient>
              </defs>

              {/* Rising ember/spark particles */}
              <circle
                ref={(el) => { sparkRefs.current[0] = el; }}
                cx="8.5"
                cy="7"
                r="1.15"
                className="fill-rose-400 dark:fill-rose-200 opacity-0"
              />
              <circle
                ref={(el) => { sparkRefs.current[1] = el; }}
                cx="12.5"
                cy="6"
                r="1.35"
                className="fill-rose-300 dark:fill-rose-100 opacity-0"
              />
              <circle
                ref={(el) => { sparkRefs.current[2] = el; }}
                cx="16"
                cy="7.5"
                r="1.05"
                className="fill-rose-500 dark:fill-rose-300 opacity-0"
              />

              {/* Sculpted Trash Lid */}
              <g ref={lidRef}>
                <path
                  fill={`url(#${lidGradId})`}
                  d="M9.5 2.75A1.75 1.75 0 0 1 11.25 1h1.5a1.75 1.75 0 0 1 1.75 1.75V4h4.25a1 1 0 1 1 0 2H5.25a1 1 0 0 1 0-2H9.5V2.75Zm1.75 0V4h1.5V2.75h-1.5Z"
                />
              </g>

              {/* Sculpted Trash Body with luminous inner ribs */}
              <g ref={bodyRef}>
                <path
                  fill={`url(#${bodyGradId})`}
                  d="M6.4 7.5h11.2l-.86 12.14A2.5 2.5 0 0 1 14.25 22h-4.5a2.5 2.5 0 0 1-2.49-2.36L6.4 7.5Z"
                />
                <rect
                  x="9.35"
                  y="10.4"
                  width="1.5"
                  height="8.1"
                  rx="0.75"
                  className="fill-rose-100/85 dark:fill-rose-950/65"
                />
                <rect
                  x="13.15"
                  y="10.4"
                  width="1.5"
                  height="8.1"
                  rx="0.75"
                  className="fill-rose-100/85 dark:fill-rose-950/65"
                />
              </g>
            </svg>
          </div>
          <div className="flex flex-col min-w-0">
            <h3
              id={titleId}
              className="text-base font-bold text-[#0F0F0F] dark:text-[#F1F1F1] leading-tight"
            >
              ลบวิดีโอนี้?
            </h3>
            <span className="text-xs text-[#8C857B] dark:text-[#AAAAAA] truncate">
              {videoTitle}
            </span>
          </div>
        </div>

        <p className="text-xs text-[#606060] dark:text-[#AAAAAA] leading-relaxed">
          วิดีโอนี้จะถูกลบออกจากฐานข้อมูลและลบไฟล์ทั้งหมดบน{' '}
          <strong className="text-[#0F0F0F] dark:text-[#F1F1F1]">OneDrive ถาวร</strong>{' '}
          โดยไม่สามารถกู้คืนได้
        </p>

        {deleteError && (
          <div
            role="alert"
            className="p-2.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 rounded-xl text-xs text-rose-600 dark:text-rose-400 font-medium"
          >
            {deleteError}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-[#0F0F0F] dark:text-[#F1F1F1] bg-zinc-100 dark:bg-white/10 hover:bg-zinc-200 dark:hover:bg-white/15 disabled:opacity-50 transition cursor-pointer"
          >
            ยกเลิก
          </button>
          <button
            type="button"
            disabled={isDeleting}
            onClick={onConfirm}
            onMouseEnter={() => setDangerEnergy(true)}
            onMouseLeave={() => setDangerEnergy(false)}
            onFocus={() => setDangerEnergy(true)}
            onBlur={() => setDangerEnergy(false)}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 active:scale-95 disabled:opacity-50 transition flex items-center gap-1.5 cursor-pointer shadow-sm shadow-rose-200 dark:shadow-none"
          >
            {isDeleting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>กำลังลบ...</span>
              </>
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>ยืนยันการลบ</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
