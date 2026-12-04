'use client';

import { useId } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Clock, Cpu, UploadCloud } from 'lucide-react';
import styles from './VideoUploadBadge.module.css';

const UPLOAD_STAGES = {
  UPLOADING: { label: 'กำลังอัปโหลด', icon: UploadCloud, busy: true },
  QUEUED: { label: 'รอคิวแปลง', icon: Clock },
  PROCESSING: { label: 'ประมวลผล', icon: Cpu, busy: true },
  TRANSCODING: { label: 'กำลังแปลง', icon: Cpu, busy: true },
  READY: { label: 'กำลังหั่น HLS' },
};

function UploadDial({ icon: Icon, progress, busy }) {
  const gradientId = useId();
  const stroke = `url(#${gradientId})`;

  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="size-6 shrink-0 overflow-visible rounded-full bg-[#FF7A00]/10 text-[#FFB067]"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#F76C21" />
          <stop offset="0.58" stopColor="#FFAA55" />
          <stop offset="1" stopColor="#FFF0BB" />
        </linearGradient>
      </defs>
      <circle cx="14" cy="14" r="11" stroke="currentColor" strokeWidth="1.6" opacity="0.22" />
      {progress !== null ? (
        <>
          <circle
            className={styles.arc}
            cx="14"
            cy="14"
            r="11"
            pathLength="100"
            stroke={stroke}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeDasharray="100 100"
            strokeDashoffset={100 - progress}
            transform="rotate(-90 14 14)"
          />
          <g className={styles.tip} style={{ transform: `rotate(${progress * 3.6}deg)` }}>
            <circle className={styles.glow} cx="14" cy="3" r="1.8" fill="#FFB067" />
            <circle cx="14" cy="3" r="0.95" fill="#FFF0BB" />
          </g>
        </>
      ) : busy ? (
        <circle
          className={styles.orbit}
          cx="14"
          cy="14"
          r="11"
          pathLength="100"
          stroke={stroke}
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeDasharray="24 76"
        />
      ) : null}
      {Icon ? (
        <Icon x="7.5" y="7.5" size={13} strokeWidth={1.9} />
      ) : (
        <g fill="currentColor" className={styles.signal}>
          <rect x="8.6" y="12" width="2.2" height="6.5" rx="1.1" />
          <rect x="12.9" y="9.2" width="2.2" height="9.3" rx="1.1" />
          <rect x="17.2" y="11" width="2.2" height="7.5" rx="1.1" />
        </g>
      )}
    </svg>
  );
}

function UploadPercentage({ progress }) {
  const reduceMotion = useReducedMotion();

  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-[#FF7A00]/14 px-1 font-mono text-[10px] leading-none font-bold text-[#FFD2A4] tabular-nums">
      <span className="sr-only">{progress}%</span>
      <span aria-hidden="true" className="grid h-[1.2em] w-[3ch] overflow-hidden text-right leading-[1.2]">
        {reduceMotion ? progress : (
          <AnimatePresence initial={false}>
            <motion.span
              key={progress}
              className="col-start-1 row-start-1"
              initial={{ y: '100%', opacity: 0 }}
              animate={{ y: '0%', opacity: 1 }}
              exit={{ y: '-100%', opacity: 0 }}
              transition={{ duration: 0.44, ease: [0.22, 1, 0.36, 1] }}
            >
              {progress}
            </motion.span>
          </AnimatePresence>
        )}
      </span>
      <span aria-hidden="true" className="text-[#FFB576]">%</span>
    </span>
  );
}

export default function VideoUploadBadge({ upload }) {
  const { status, progress } = upload;
  const { label, icon, busy } = UPLOAD_STAGES[status];

  return (
    <span className="pointer-events-none absolute inset-x-2 top-2 z-30 flex">
      <span className="inline-flex min-w-0 items-center gap-1 rounded-full border border-[#FF963D]/55 bg-linear-to-br from-[#362217]/96 to-[#1B130F]/95 py-0.5 pr-1 pl-0.5 text-[11px] leading-none font-semibold text-[#FFF1E3] shadow-[0_2px_8px_#0006] backdrop-blur-sm">
        <UploadDial icon={icon} progress={progress} busy={busy} />
        <span className="truncate">{label}</span>
        {progress !== null && <UploadPercentage progress={progress} />}
      </span>
    </span>
  );
}
