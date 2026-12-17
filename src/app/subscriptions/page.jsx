import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import ChannelDirectory from './ChannelDirectory';
import { ChevronLeft, ChevronRight, UsersRound } from 'lucide-react';
import VideoCard from '@/components/VideoCard';
import { getCachedServerSession } from '@/lib/access';
import { getDb, retryDbRead } from '@/lib/db';
import { subscriptionFeed } from '@/lib/channelVideos';
import { resolveServerMaturePreference } from '@/lib/matureAccess';

export const metadata = { title: 'การติดตาม - TubeLock' };

export default async function SubscriptionsPage({ searchParams }) {
  const [viewer, cookieStore, params] = await Promise.all([getCachedServerSession(), cookies(), searchParams]);
  if (!viewer) redirect('/login?from=/subscriptions');
  const page = /^[1-9]\d{0,5}$/.test(params.page) ? Number(params.page) : 1;
  const pageUrl = number => `/subscriptions?page=${number}`;
  const sql = getDb();
  const preference = await resolveServerMaturePreference(cookieStore, viewer.id, sql);
  const { channels, videos, hasNext } = await retryDbRead(() => subscriptionFeed(sql, viewer.id, preference, page));

  return (
    <div className="mx-auto max-w-[1800px] px-4 py-6 pb-24 text-[#171717] sm:px-7 dark:text-[#f5f5f5]">
      <ChannelDirectory channels={channels} />
      {videos.length ? (
        <>
          <h2 className="mb-4 text-lg font-bold">วิดีโอล่าสุด</h2>
          <div className="grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {videos.map(video => <VideoCard key={video.id} video={video} />)}
          </div>
        </>
      ) : (
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          <UsersRound className="size-12 text-brand" />
          <p>{channels.length ? 'ยังไม่มีวิดีโอที่แสดงได้ในหน้านี้' : 'กดติดตามช่องที่ชอบ แล้ววิดีโอใหม่จะมาอยู่ที่นี่'}</p>
          <Link href="/" className="rounded-full bg-brand px-5 py-2 font-bold text-[#221508]">สำรวจวิดีโอ</Link>
        </div>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label="หน้าวิดีโอ" className="mt-8 flex justify-center gap-6 text-sm font-semibold">
          {page > 1 && <Link className="flex items-center gap-1" href={pageUrl(page - 1)}><ChevronLeft size={16} /> ก่อนหน้า</Link>}
          {hasNext && <Link className="flex items-center gap-1" href={pageUrl(page + 1)}>ถัดไป <ChevronRight size={16} /></Link>}
        </nav>
      )}
    </div>
  );
}
