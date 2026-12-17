import { Suspense } from 'react';
import FeedSkeleton from '@/components/FeedSkeleton';
import { cookies } from 'next/headers';
import { getCachedServerSession } from '@/lib/access';
import { getDb } from '@/lib/db';
import { loadHomeFeed } from '@/lib/homeFeed';
import HomeFeed from './HomeFeed';

export default function FeedPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-xl md:max-w-none md:p-6"><FeedSkeleton home count={6} /></div>}>
      <InitialHome />
    </Suspense>
  );
}

async function InitialHome() {
  const [cookieStore, session] = await Promise.all([cookies(), getCachedServerSession()]);
  let initialFeed = null;
  try {
    initialFeed = await loadHomeFeed(getDb(), cookieStore, session?.id ?? null, {
      includePlaylists: true, homeCategory: 'all',
    });
  } catch (error) {
    console.warn('[HOME_FEED_INITIAL_LOAD]', error?.message);
  }

  return <HomeFeed initialFeed={initialFeed} />;
}
