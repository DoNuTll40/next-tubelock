import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { BellOff, ChevronLeft, ChevronRight, UsersRound } from 'lucide-react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import VideoCard from '@/components/VideoCard';
import { getCachedServerSession } from '@/lib/access';
import { getDb, retryDbRead } from '@/lib/db';
import { getChannelHref } from '@/lib/channelHandle';
import { subscriptionFeed } from '@/lib/channelVideos';
import { resolveServerMaturePreference } from '@/lib/matureAccess';

export const metadata = { title: 'การติดตาม - TubeLock' };

export default async function SubscriptionsPage({ searchParams }) {
  const [viewer, cookieStore, params] = await Promise.all([getCachedServerSession(), cookies(), searchParams]);
  if (!viewer) redirect('/login?from=/subscriptions');
  const page = /^[1-9]\d{0,5}$/.test(params.page) ? Number(params.page) : 1;
  const sql = getDb();
  const preference = await resolveServerMaturePreference(cookieStore, viewer.id, sql);
  const { channels, videos, hasNext } = await retryDbRead(() => subscriptionFeed(sql, viewer.id, preference, page));

  return (
    <div className="mx-auto max-w-[1800px] px-4 py-6 pb-24 text-[#171717] sm:px-7 dark:text-[#f5f5f5]">
      <h1 className="flex items-center gap-3 text-2xl font-bold">
        <UsersRound className="text-brand" /> การติดตาม
        <span className="text-sm font-medium text-[#686868] dark:text-[#aaa]">{channels.length.toLocaleString('th-TH')} ช่อง</span>
      </h1>
      {channels.length > 0 && (
        <nav aria-label="ช่องที่ติดตาม" className="my-5 flex gap-2 overflow-x-auto pb-3">
          {channels.map(channel => {
            const name = channel.name || channel.handle || 'ช่องที่ติดตาม';
            const href = getChannelHref(channel.handle);
            const Tag = href ? Link : 'span';
            return (
              <Tag key={channel.id} {...(href ? { href, prefetch: false } : {})}
                className="flex shrink-0 items-center gap-2 rounded-full border border-black/10 bg-black/[.03] py-1.5 pr-3.5 pl-1.5 text-sm font-semibold hover:border-brand dark:border-white/10 dark:bg-white/5">
                {channel.picture ? <BrowserMediaImage alt="" src={channel.picture} referrerPolicy="no-referrer" className="size-8 rounded-full object-cover" />
                  : <span className="grid size-8 place-items-center rounded-full bg-brand/15 text-brand">{name.slice(0, 1)}</span>}
                <span className="max-w-44 truncate">{name}</span>
                {!channel.notifications_enabled && <BellOff size={14} aria-label="ปิดการแจ้งเตือน" className="opacity-70" />}
              </Tag>
            );
          })}
        </nav>
      )}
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
          {page > 1 && <Link className="flex items-center gap-1" href={`/subscriptions?page=${page - 1}`}><ChevronLeft size={16} /> ก่อนหน้า</Link>}
          {hasNext && <Link className="flex items-center gap-1" href={`/subscriptions?page=${page + 1}`}>ถัดไป <ChevronRight size={16} /></Link>}
        </nav>
      )}
    </div>
  );
}
