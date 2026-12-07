'use client';

import { useEffect, useId, useRef } from 'react';
import gsap from 'gsap';

/**
 * TubeLock Studio Editor loading splash with GSAP-choreographed SVG emblem,
 * orbital precision dial, rising sparks, and studio timeline waveform.
 */
export default function StudioLoadingSplash({
  message = 'กำลังโหลด TubeLock Studio Editor...',
}) {
  const frameGradId = useId();
  const playGradId = useId();
  const arcGradId = useId();

  const rootRef = useRef(null);
  const orbitOuterRef = useRef(null);
  const orbitInnerRef = useRef(null);
  const emblemRef = useRef(null);
  const clapperRef = useRef(null);
  const playCoreRef = useRef(null);
  const sparkRefs = useRef([]);
  const waveRefs = useRef([]);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const ctx = gsap.context(() => {
      // Crisp entrance
      gsap.fromTo(
        rootRef.current,
        { opacity: 0, y: 8 },
        { opacity: 1, y: 0, duration: 0.28, ease: 'power3.out' }
      );

      // Precision orbital rings (counter-rotating)
      if (orbitOuterRef.current) {
        gsap.to(orbitOuterRef.current, {
          rotation: 360,
          transformOrigin: '50% 50%',
          duration: 7.5,
          repeat: -1,
          ease: 'none',
        });
      }
      if (orbitInnerRef.current) {
        gsap.to(orbitInnerRef.current, {
          rotation: -360,
          transformOrigin: '50% 50%',
          duration: 3.4,
          repeat: -1,
          ease: 'none',
        });
      }

      // Emblem gentle float + clapperboard snap + play core pulse
      if (emblemRef.current) {
        gsap.to(emblemRef.current, {
          y: -2.5,
          duration: 1.4,
          yoyo: true,
          repeat: -1,
          ease: 'sine.inOut',
        });
      }

      if (clapperRef.current) {
        gsap
          .timeline({ repeat: -1, repeatDelay: 1.1 })
          .to(clapperRef.current, {
            rotation: -14,
            y: -1.5,
            transformOrigin: '14% 100%',
            duration: 0.26,
            ease: 'power2.out',
          })
          .to(clapperRef.current, {
            rotation: 0,
            y: 0,
            duration: 0.22,
            ease: 'back.out(2.6)',
          });
      }

      if (playCoreRef.current) {
        gsap.to(playCoreRef.current, {
          scale: 1.1,
          transformOrigin: '50% 50%',
          duration: 0.85,
          yoyo: true,
          repeat: -1,
          ease: 'sine.inOut',
        });
      }

      // Rising orange studio sparks
      const sparks = sparkRefs.current.filter(Boolean);
      const drifts = [-9, 2, 10];
      sparks.forEach((spark, i) => {
        gsap
          .timeline({ repeat: -1, delay: i * 0.55 })
          .fromTo(
            spark,
            { opacity: 0, x: 0, y: 4, scale: 0.45, transformOrigin: 'center' },
            {
              keyframes: [
                { opacity: 0.95, x: drifts[i] * 0.35, y: -8, scale: 1, duration: 0.48, ease: 'power1.out' },
                { opacity: 0.65, x: drifts[i] * 0.8, y: -22, scale: 0.72, duration: 0.65, ease: 'none' },
                { opacity: 0, x: drifts[i], y: -32, scale: 0.25, duration: 0.45, ease: 'power1.in' },
              ],
            }
          );
      });

      // Timeline waveform bars
      const waves = waveRefs.current.filter(Boolean);
      if (waves.length > 0) {
        gsap.to(waves, {
          scaleY: 1,
          opacity: 1,
          transformOrigin: '50% 100%',
          duration: 0.52,
          stagger: {
            each: 0.09,
            repeat: -1,
            yoyo: true,
          },
          ease: 'sine.inOut',
        });
      }
    }, rootRef);

    return () => ctx.revert();
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      className="h-[calc(100dvh-3.5rem)] w-full overflow-hidden flex flex-col items-center justify-center px-6 bg-[#FBF9F5] dark:bg-[#0F0F0F] select-none"
    >
      <div ref={rootRef} className="flex flex-col items-center">
        {/* Main Studio SVG Emblem */}
        <div className="relative w-28 h-28 flex items-center justify-center text-[#FF7A00]">
          <svg
            viewBox="0 0 120 120"
            className="w-28 h-28 overflow-visible"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <linearGradient id={frameGradId} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#FFB35C" />
                <stop offset="55%" stopColor="#FF7A00" />
                <stop offset="100%" stopColor="#C85200" />
              </linearGradient>
              <linearGradient id={playGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FFF7ED" />
                <stop offset="100%" stopColor="#FFD2A6" />
              </linearGradient>
              <linearGradient id={arcGradId} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#FF7A00" stopOpacity="1" />
                <stop offset="65%" stopColor="#FF9F43" stopOpacity="0.35" />
                <stop offset="100%" stopColor="#FF7A00" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Outer precision studio tick ring */}
            <g ref={orbitOuterRef} className="opacity-35 dark:opacity-25">
              <circle
                cx="60"
                cy="60"
                r="52"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeDasharray="3 7"
                strokeLinecap="round"
              />
            </g>

            {/* Inner glowing orbital sweep arc */}
            <g
              ref={orbitInnerRef}
              style={{
                filter: 'drop-shadow(0 0 4px color-mix(in srgb, currentColor 45%, transparent))',
              }}
            >
              <circle
                cx="60"
                cy="60"
                r="44"
                fill="none"
                stroke={`url(#${arcGradId})`}
                strokeWidth="2.4"
                strokeDasharray="96 184"
                strokeLinecap="round"
              />
              <circle cx="60" cy="16" r="2.6" fill="#FFB35C" />
            </g>

            {/* Rising warm sparks */}
            <circle
              ref={(el) => { sparkRefs.current[0] = el; }}
              cx="46"
              cy="34"
              r="2.1"
              className="fill-[#FF963D] dark:fill-[#FFC28B] opacity-0"
            />
            <circle
              ref={(el) => { sparkRefs.current[1] = el; }}
              cx="61"
              cy="28"
              r="2.5"
              className="fill-[#FF7A00] dark:fill-[#FFE4C7] opacity-0"
            />
            <circle
              ref={(el) => { sparkRefs.current[2] = el; }}
              cx="74"
              cy="35"
              r="1.9"
              className="fill-[#FF963D] dark:fill-[#FF963D] opacity-0"
            />

            {/* Sculpted Studio Clapperboard / Video Frame Emblem */}
            <g
              ref={emblemRef}
              style={{
                filter: 'drop-shadow(0 6px 14px color-mix(in srgb, currentColor 28%, transparent))',
              }}
            >
              {/* Top clapper bar */}
              <g ref={clapperRef}>
                <path
                  fill={`url(#${frameGradId})`}
                  d="M36 44.5c0-3.3 2.7-6 6-6h36c3.3 0 6 2.7 6 6v4.5H36v-4.5Z"
                />
                <path
                  d="M47 38.5 43.5 49M61 38.5 57.5 49M75 38.5 71.5 49"
                  stroke="#FFF7ED"
                  strokeOpacity="0.5"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              </g>

              {/* Main frame body */}
              <rect
                x="36"
                y="48"
                width="48"
                height="34"
                rx="8"
                fill={`url(#${frameGradId})`}
              />

              {/* Subtle inner screen inset */}
              <rect
                x="39.5"
                y="51.5"
                width="41"
                height="27"
                rx="5.5"
                fill="#1B0E04"
                fillOpacity="0.22"
              />

              {/* Glowing Play Core */}
              <g ref={playCoreRef}>
                <path
                  fill={`url(#${playGradId})`}
                  d="M55.5 58.6c0-1.15 1.24-1.88 2.24-1.31l10.2 5.88c1 .58 1 2.04 0 2.62l-10.2 5.88c-1 .57-2.24-.16-2.24-1.31V58.6Z"
                />
              </g>
            </g>
          </svg>
        </div>

        {/* Studio Timeline Equalizer Micro-Bars */}
        <div className="mt-4 flex items-end justify-center gap-1.5 h-5" aria-hidden="true">
          {[0.35, 0.55, 0.3, 0.6, 0.4].map((initialScale, i) => (
            <span
              key={i}
              ref={(el) => { waveRefs.current[i] = el; }}
              style={{ transform: `scaleY(${initialScale})` }}
              className="w-1 h-4 rounded-full bg-[#FF7A00] opacity-55 origin-bottom"
            />
          ))}
        </div>

        {/* Wordmark & Status */}
        <div className="mt-3.5 text-center space-y-1">
          <div className="text-sm font-bold tracking-tight text-[#212529] dark:text-[#F5F5F5]">
            Tube<span className="text-[#FF7A00]">Lock</span>{' '}
            <span className="font-semibold text-[#6C655D] dark:text-[#A3A3A3]">Studio</span>
          </div>
          <p className="text-xs text-[#8C857B] dark:text-[#8E8E8E]">{message}</p>
        </div>
      </div>
    </div>
  );
}
