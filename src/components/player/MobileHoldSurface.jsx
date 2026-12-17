'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';

// Only this layer starts a hold. Controls, settings and the seek track are siblings.
export default function MobileHoldSurface({ video, disabled, onClick, onHold }) {
  const notifyHold = useEffectEvent(onHold);
  const surface = useRef(null);
  const suppressClick = useRef(false);
  const [boosting, setBoosting] = useState(false);

  useEffect(() => {
    const element = surface.current;
    if (disabled || !element) return;
    let gesture;

    function finish(event) {
      if (!gesture) return;
      const { timer, media, rate, controller } = gesture;
      gesture = null;
      controller.abort();
      clearTimeout(timer);
      if (event?.type !== 'pointerup') suppressClick.current = true;
      if (rate != null) {
        if (media.playbackRate === 2) media.playbackRate = rate;
        setBoosting(false);
      }
    }

    function start(event) {
      if (!event.isPrimary || event.button !== 0 || gesture) return;
      suppressClick.current = false;
      const media = video.current;
      if (!media || media.paused || media.ended || media.seeking) return;

      const { pointerId, clientX, clientY } = event;
      const controller = new AbortController();
      const options = { capture: true, signal: controller.signal };
      gesture = { media, controller };
      gesture.timer = setTimeout(() => {
        if (video.current !== media || media.paused || media.ended || media.seeking) {
          finish();
          return;
        }
        suppressClick.current = true;
        gesture.rate = media.playbackRate;
        // Use the element directly so the temporary speed never changes user preferences.
        media.playbackRate = 2;
        setBoosting(true);
        notifyHold();
      }, 400);

      window.addEventListener('pointermove', (move) => {
        if (move.pointerId === pointerId && Math.hypot(move.clientX - clientX, move.clientY - clientY) > 10) {
          finish();
        }
      }, options);
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'pagehide', 'scroll']) {
        window.addEventListener(type, finish, options);
      }
      window.addEventListener('blur', finish, { signal: controller.signal });
      document.addEventListener('visibilitychange', finish, options);
      for (const type of ['pause', 'seeking', 'ended', 'emptied']) {
        media.addEventListener(type, finish, options);
      }
    }

    element.addEventListener('pointerdown', start);
    return () => {
      element.removeEventListener('pointerdown', start);
      finish();
    };
  }, [disabled, video]);

  return (
    <div
      ref={surface}
      className="absolute inset-0 z-10 touch-manipulation select-none [-webkit-touch-callout:none]"
      onClick={(event) => {
        if (!suppressClick.current) onClick(event);
      }}
    >
      {boosting && (
        <span className="pointer-events-none absolute left-1/2 top-[calc(0.75rem+var(--player-safe-top,0px))] -translate-x-1/2 rounded-full bg-black/65 px-3 py-1 text-xs font-semibold text-white">
          2× ▸▸
        </span>
      )}
    </div>
  );
}
