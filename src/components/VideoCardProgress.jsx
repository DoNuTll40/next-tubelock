'use client';

import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import styles from './VideoCardProgress.module.css';

export default function VideoCardProgress({ ref, savedProgress, compact = false }) {
  const trackRef = useRef(null);
  const [preview, setPreview] = useState(null);
  const hasPreview = preview !== null;
  const playing = preview?.playing === true;

  useImperativeHandle(ref, () => ({
    update(nextReel) {
      setPreview((current) => {
        if (nextReel) return { ...nextReel, playing: true };
        return current?.playing ? { ...current, playing: false } : current;
      });
    },
  }), []);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || !hasPreview) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tween = gsap.to(track, {
      '--progress-split': playing ? 1 : 0,
      duration: reducedMotion ? 0 : playing ? 0.3 : 0.22,
      ease: 'power2.inOut',
      // Keep the last segment geometry until every gap closes on exit.
      onComplete: playing ? undefined : () => setPreview((current) => current?.playing ? current : null),
    });
    return () => tween.kill();
  }, [playing, hasPreview]);

  const hasSavedProgress = savedProgress > 0;
  if (!hasSavedProgress && !hasPreview) return null;

  const count = preview?.segmentCount ?? 1;
  const reelProgress = preview ? (preview.segmentIndex + preview.segmentProgress) / count : 0;

  return (
    <div
      ref={trackRef}
      aria-hidden="true"
      className={`${styles.track} ${compact ? styles.compact : ''}`}
      style={{
        '--saved-progress': (savedProgress || 0) / 100,
        '--reel-progress': reelProgress,
        '--saved-opacity': hasSavedProgress ? 1 : 0,
        '--segment-count': count,
      }}
    >
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className={styles.segment} style={{ '--segment-index': index }}>
          <span className={styles.fill} />
        </span>
      ))}
    </div>
  );
}
