import { cookies } from 'next/headers';
import { getCachedServerSession } from '@/lib/access';
import { getDb } from '@/lib/db';
import { loadHomeFeed } from '@/lib/homeFeed';
import HomeFeed from './HomeFeed';

export default async function FeedPage() {
  const [cookieStore, session] = await Promise.all([cookies(), getCachedServerSession()]);
  let initialFeed = null;
  try {
    initialFeed = await loadHomeFeed(getDb(), cookieStore, session?.id ?? null, {
      includePlaylists: true,
    });
  } catch (error) {
    console.warn('[HOME_FEED_INITIAL_LOAD]', error?.message);
  }

  return <HomeFeed initialFeed={initialFeed} />;
}
