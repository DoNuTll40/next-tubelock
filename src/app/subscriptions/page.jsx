import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import ChannelDirectory from './ChannelDirectory';
import { UsersRound } from 'lucide-react';
import SubscriptionGrid from './SubscriptionGrid';
import { getCachedServerSession } from '@/lib/access';
import { getDb, retryDbRead } from '@/lib/db';
import { subscriptionChannels, subscriptionFeed } from '@/lib/channelVideos';
import { resolveServerMaturePreference } from '@/lib/matureAccess';

export const metadata = { title: 'การติดตาม - TubeLock' };

export default async function SubscriptionsPage() {
  const [viewer, cookieStore] = await Promise.all([getCachedServerSession(), cookies()]);
  if (!viewer) redirect('/login?from=/subscriptions');
  const sql = getDb();
  const preference = await resolveServerMaturePreference(cookieStore, viewer.id, sql);
  const [channels, batch] = await Promise.all([
    retryDbRead(() => subscriptionChannels(sql, viewer.id)),
    retryDbRead(() => subscriptionFeed(sql, viewer.id, preference)),
  ]);
  const feedKey = JSON.stringify([viewer.id, preference.mode, channels.map(c => c.id), batch.videos.map(v => v.id)]);

  return (
    <div className="mx-auto max-w-[1800px] px-4 py-6 pb-24 text-[#171717] sm:px-7 dark:text-[#f5f5f5]">
      <ChannelDirectory channels={channels} />
      {batch.videos.length ? (
        <>
          <h2 className="mb-4 text-lg font-bold">วิดีโอล่าสุด</h2>
          <SubscriptionGrid key={feedKey} feedKey={feedKey} initial={batch} viewerId={viewer.id} mode={preference.mode} />
        </>
      ) : (
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          <UsersRound className="size-12 text-brand" />
          <p>{channels.length ? 'ยังไม่มีวิดีโอที่แสดงได้ในหน้านี้' : 'กดติดตามช่องที่ชอบ แล้ววิดีโอใหม่จะมาอยู่ที่นี่'}</p>
          <Link href="/" className="rounded-full bg-brand px-5 py-2 font-bold text-[#221508]">สำรวจวิดีโอ</Link>
        </div>
      )}
    </div>
  );
}
