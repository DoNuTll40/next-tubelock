import { useId } from 'react';
import styles from './MatureFeedFlameIcon.module.css';

export default function MatureFeedFlameIcon() {
  const gradientId = useId();

  return (
    <svg
      viewBox="0 0 24 24"
      className="pointer-events-none size-5 shrink-0 overflow-visible"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" className="text-rose-500 dark:text-rose-200" />
          <stop offset="1" stopColor="currentColor" className="text-rose-700 dark:text-rose-500" />
        </linearGradient>
      </defs>
      <g className={styles.flame}>
        <path
          fill={`url(#${gradientId})`}
          d="M11.5 2.2c-.1 3.7-3.1 5.1-3 8.1-.9-.4-1.6-1.3-1.7-2.5-2 2-3.1 4.4-3.1 7 0 4.3 3.5 7.3 8.3 7.3s8.2-3.1 8.2-7.5c0-2.7-1.6-5.1-3.5-6.7-.1 1.2-.7 2.2-1.5 2.6.2-3.4-1.3-6.3-3.7-8.3Z"
        />
        <path
          className={`${styles.core} fill-rose-200 dark:fill-rose-100`}
          d="M12.5 11.7c.3 2.1 3.1 3.2 3.1 5.6 0 1.9-1.5 3.2-3.6 3.2s-3.6-1.3-3.6-3.2c0-1.4.7-2.5 1.7-3.3.1.8.4 1.3 1 1.6 0-1.4.6-2.7 1.4-3.9Z"
        />
      </g>
      <circle
        className={`${styles.ember} fill-rose-500 dark:fill-rose-300`}
        cx="17.5"
        cy="7"
        r="1.45"
      />
      <circle
        className={`${styles.ember} ${styles.emberLeft} fill-rose-500 dark:fill-rose-200`}
        cx="7.5"
        cy="5.5"
        r="1.15"
      />
    </svg>
  );
}
