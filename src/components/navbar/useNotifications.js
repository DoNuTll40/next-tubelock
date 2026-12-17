import { useCallback, useEffect, useRef, useState } from 'react';
import { markNotificationsRead, mergeNotifications } from './notificationInbox';

const endpoint = '/api/notifications';

export default function useNotifications(open) {
  const [page, setPage] = useState(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef(null);
  const writes = useRef(Promise.resolve());

  const load = useCallback(async (cursor = null) => {
    if (request.current || document.hidden || expired) return;

    const controller = new AbortController();
    request.current = controller;
    if (cursor) setLoadingMore(true);
    try {
      // A slow poll must never undo a read just acknowledged by the server.
      const pending = writes.current;
      await pending;
      if (controller.signal.aborted) return;
      const params = new URLSearchParams(open ? { limit: '20' } : { count: '1' });
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`${endpoint}?${params}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401) return setExpired(true);
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error();
      if (controller.signal.aborted || writes.current !== pending) return;
      setUnreadCount(data.unreadCount);
      if (open) {
        setPage((current) => mergeNotifications(current, data, Boolean(cursor)));
        setError('');
      }
    } catch {
      if (!controller.signal.aborted && open) setError('โหลดการแจ้งเตือนไม่สำเร็จ');
    } finally {
      if (cursor) setLoadingMore(false);
      if (request.current === controller) request.current = null;
    }
  }, [open, expired]);

  useEffect(() => {
    if (expired) return;
    const refresh = () => { void load(); };
    refresh();
    const interval = window.setInterval(refresh, open ? 30_000 : 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      request.current?.abort();
      request.current = null;
    };
  }, [open, expired, load]);

  function markRead(selection) {
    // Keep counts in order even if the user marks multiple rows in succession.
    writes.current = writes.current.then(async () => {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
        keepalive: true,
      });
      if (response.status === 401) return setExpired(true);
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error();
      const now = new Date().toISOString();
      setPage((current) => markNotificationsRead(current, selection, now));
      setUnreadCount(data.unreadCount);
      setError('');
    }).catch(() => setError('บันทึกสถานะการอ่านไม่สำเร็จ'));
  }

  return { page, unreadCount, expired, error, loadingMore, load, markRead };
}
