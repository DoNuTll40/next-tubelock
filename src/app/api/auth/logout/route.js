import { safeReturnUrl } from '@/lib/oauthState';
import { evictCachedServerSession } from '@/lib/access';
import { MATURE_FEED_COOKIE, MATURE_META_COOKIE, POSTER_PREFERENCE } from '@/lib/posterPreference';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getDb } from '@/lib/db';

export async function GET(request) {
    const { searchParams } = new URL(request.url);
    const redirectTo = searchParams.get('from') || '/login';

    const cookieStore = await cookies();
    const token = cookieStore.get('tubelock_session')?.value;

    // Deactivate the session and clear the shared cache.
    if (token) {
        evictCachedServerSession(token);
        try {
            const sql = getDb();
            await sql`
                UPDATE user_sessions
                SET is_active = FALSE
                WHERE session_token = ${token}
            `;
            evictCachedServerSession(token);
        } catch (err) {
            console.error('[Logout DB Error]:', err);
        }
    }

    // Clear session & mature content unlock cookies on logout
    const expiredOpts = {
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 0,
        path: '/',
    };
    cookieStore.set('tubelock_session', '', { ...expiredOpts, httpOnly: true });
    cookieStore.set(MATURE_FEED_COOKIE, '', expiredOpts);
    cookieStore.set(MATURE_META_COOKIE, '', expiredOpts);
    cookieStore.set(POSTER_PREFERENCE, '', expiredOpts);

    return NextResponse.redirect(safeReturnUrl(redirectTo, request.url, '/login'));
}
