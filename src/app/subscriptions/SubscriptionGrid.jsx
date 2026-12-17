'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import VideoCard from '@/components/VideoCard';
import { MATURE_CHANGE_EVENT, MATURE_SYNC_STORAGE_KEY } from '@/lib/posterPreference';

// One in-memory entry for returning from Watch. Never persist video metadata on disk.
let previous;
const grid = 'grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4';

export default function SubscriptionGrid({ initial, feedKey, viewerId, mode }) {
  const router = useRouter();
  const [batch, setBatch] = useState(() =>
    previous?.key === feedKey && previous.expires > Date.now() ? previous.batch : initial);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const sentinel = useRef(null);
  const pending = useRef(null);
  const { videos, cursor } = batch;

  useLayoutEffect(() => {
    const y = previous?.key === feedKey && previous.batch === batch ? previous.y : 0;
    if (!y) return;
    const frame = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(frame);
  }, [feedKey, batch]);

  useEffect(() => {
    function refresh(event) {
      if (event.type === 'storage' && event.key !== MATURE_SYNC_STORAGE_KEY) return;
      previous = null;
      pending.current?.abort();
      pending.current = null;
      setLoading(false);
      setFailed(false);
      router.refresh();
    }
    window.addEventListener(MATURE_CHANGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(MATURE_CHANGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      pending.current?.abort();
      pending.current = null;
    };
  }, [router]);

  const load = useCallback(async () => {
    if (!cursor || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch('/api/subscriptions/feed', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cursor, mode, viewerId }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
      });
      if (res.status === 409 || res.status === 401) {
        previous = null;
        router.refresh();
      }
      if (!res.ok) throw new Error('Feed unavailable');
      const next = await res.json();
      if (request.signal.aborted) return;
      const seen = new Set(videos.map(v => String(v.id)));
      setBatch({ videos: videos.concat(next.videos.filter(v => !seen.has(String(v.id)))), cursor: next.cursor });
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [cursor, mode, viewerId, router, videos]);

  useEffect(() => {
    if (!cursor || failed || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) load();
    }, { rootMargin: '0px 0px 800px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [cursor, load, failed]);

  return (
    <>
      <div className={grid} onClickCapture={event => {
        if (event.target.closest('a[href^="/watch/"]')) {
          previous = { key: feedKey, batch, y: window.scrollY, expires: Date.now() + 30 * 60_000 };
        }
      }}>
        {videos.map(video => <VideoCard key={video.id} video={video} />)}
      </div>
      {cursor && <div ref={sentinel} className="mt-8 text-center text-sm" aria-live="polite">
        {loading ? (
          <div role="status" className={grid}>
            <span className="sr-only">กำลังโหลดวิดีโอ</span>
            {[1, 2, 3, 4].map(n => <div key={n} className="aspect-video rounded-xl bg-current/10 motion-safe:animate-pulse" />)}
          </div>
        ) : (
          <button type="button" onClick={load} className="rounded-full bg-brand/10 px-5 py-2 font-semibold text-brand">
            {failed ? 'โหลดไม่สำเร็จ · ลองอีกครั้ง' : 'โหลดวิดีโอเพิ่ม'}
          </button>
        )}
      </div>}
    </>
  );
}
