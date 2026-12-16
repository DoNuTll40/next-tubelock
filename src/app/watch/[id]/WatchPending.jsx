'use client';

import { useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Film, RefreshCw, VideoOff } from 'lucide-react';

const messages = {
  UPLOADING: 'กำลังอัปโหลดวิดีโอ',
  QUEUED: 'วิดีโออยู่ในคิวประมวลผล',
  FAILED: 'ประมวลผลวิดีโอไม่สำเร็จ',
};

export default function WatchPending({ status, progress }) {
  const router = useRouter();
  const [checking, startTransition] = useTransition();
  const failed = status === 'FAILED';
  const percent = Math.min(99, Math.max(0, Math.floor(progress)));
  const showProgress = ['PROCESSING', 'TRANSCODING'].includes(status) && percent > 0;
  const Icon = failed ? VideoOff : Film;

  useEffect(() => {
    if (failed || checking) return;
    const check = () => {
      if (!document.hidden) startTransition(() => router.refresh());
    };
    const timer = setInterval(check, 10000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [router, failed, checking]);

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center px-6 text-center">
      <div className="mb-6 rounded-3xl border border-orange-500/25 bg-orange-500/10 p-5 text-orange-500">
        <Icon size={40} aria-hidden="true" />
      </div>
      <h1 className="text-2xl font-bold">{messages[status] || 'กำลังประมวลผลวิดีโอ'}</h1>
      <p className="mt-3 text-sm leading-6 text-neutral-600 dark:text-neutral-400" role="status">
        {failed ? 'ยังเปิดวิดีโอนี้ไม่ได้ โปรดลองอีกครั้งภายหลัง' :
          'เมื่อวิดีโอพร้อม ระบบจะแสดงเครื่องเล่นในหน้านี้โดยอัตโนมัติ'}
      </p>
      {showProgress && (
        <div className="mt-6 flex w-full max-w-xs items-center gap-4">
          <progress aria-label="ความคืบหน้าการประมวลผล" value={percent} max={100}
            className="h-2 min-w-0 flex-1 overflow-hidden rounded-full accent-orange-500" />
          <strong className="text-sm tabular-nums text-orange-500">{percent}%</strong>
        </div>
      )}
      <button type="button" disabled={checking} onClick={() => startTransition(() => router.refresh())}
        className="mt-7 flex items-center gap-2 rounded-full bg-neutral-500/10 px-5 py-3 text-sm font-semibold hover:bg-neutral-500/20 disabled:opacity-60">
        <RefreshCw size={16} className={checking ? 'animate-spin' : ''} aria-hidden="true" />
        {checking ? 'กำลังตรวจสอบ…' : 'ตรวจสอบสถานะอีกครั้ง'}
      </button>
    </main>
  );
}
