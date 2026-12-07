'use client';

import styles from './ProfileMenuIcons.module.css';

function wrapClass(active, className = '') {
  return `inline-flex items-center justify-center shrink-0 ${active ? styles.active : ''} ${className}`;
}

export function ChannelAtIcon({ active = false, className = '' }) {
  return (
    <span className={wrapClass(active, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        <circle
          cx="12"
          cy="12"
          r="3.75"
          className={`${styles.atCore} ${
            active
              ? 'fill-current/18'
              : 'fill-transparent group-hover:fill-current/15 group-focus-visible:fill-current/15'
          }`}
        />
        <path
          d="M15.75 8.25v4.85a2.4 2.4 0 0 0 4.8 0V12a8.55 8.55 0 1 0-3.35 6.8"
          className={styles.atTail}
        />
      </svg>
    </span>
  );
}

export function AccountUserIcon({ active = false, className = '' }) {
  return (
    <span className={wrapClass(active, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        <circle
          cx="12"
          cy="8"
          r="3.75"
          className={`${styles.head} ${
            active
              ? 'fill-current/18'
              : 'fill-transparent group-hover:fill-current/15 group-focus-visible:fill-current/15'
          }`}
        />
        <path
          d="M5 20a7 7 0 0 1 14 0"
          className={`${styles.body} ${
            active
              ? 'fill-current/12'
              : 'fill-transparent group-hover:fill-current/10 group-focus-visible:fill-current/10'
          }`}
        />
      </svg>
    </span>
  );
}

export function DisplaySlidersIcon({ active = false, className = '' }) {
  return (
    <span className={wrapClass(active, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        {/* 3 vertical tracks */}
        <line x1="6" y1="4" x2="6" y2="20" className="opacity-45" />
        <line x1="12" y1="4" x2="12" y2="20" className="opacity-45" />
        <line x1="18" y1="4" x2="18" y2="20" className="opacity-45" />
        {/* 3 animated slider knobs */}
        <circle cx="6" cy="9" r="2.15" className={`${styles.knob1} fill-[#FFFDFA] dark:fill-[#191818]`} />
        <circle cx="12" cy="15" r="2.15" className={`${styles.knob2} fill-[#FFFDFA] dark:fill-[#191818]`} />
        <circle cx="18" cy="10" r="2.15" className={`${styles.knob3} fill-[#FFFDFA] dark:fill-[#191818]`} />
      </svg>
    </span>
  );
}

export function PlayerPlayIcon({ active = false, className = '' }) {
  return (
    <span className={wrapClass(active, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        <circle
          cx="12"
          cy="12"
          r="9"
          className={`${styles.ring} ${
            active
              ? 'fill-current/12'
              : 'fill-transparent group-hover:fill-current/10 group-focus-visible:fill-current/10'
          }`}
        />
        <polygon
          points="10 8.5 16 12 10 15.5 10 8.5"
          className={`${styles.playTri} ${
            active
              ? 'fill-current'
              : 'fill-current/20 group-hover:fill-current group-focus-visible:fill-current'
          }`}
        />
      </svg>
    </span>
  );
}

export function PrivacyShieldIcon({ active = false, className = '' }) {
  return (
    <span className={wrapClass(active, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        <path
          d="M12 2.75 4.75 5.8v5.55c0 4.8 3.05 8.95 7.25 10.4 4.2-1.45 7.25-5.6 7.25-10.4V5.8L12 2.75Z"
          className={`${styles.shieldBody} ${
            active
              ? 'fill-current/16'
              : 'fill-transparent group-hover:fill-current/12 group-focus-visible:fill-current/12'
          }`}
        />
        <path d="m9.1 12.1 2.05 2.05 3.95-4.15" className={styles.shieldCheck} />
      </svg>
    </span>
  );
}

export function LogoutDoorIcon({ className = '' }) {
  return (
    <span className={wrapClass(false, className)} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-[18px] ${styles.icon}`}
      >
        <path d="M9 21H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3H9" />
        <g className={styles.logoutArrow}>
          <path d="M16 17l5-5-5-5" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </g>
      </svg>
    </span>
  );
}
