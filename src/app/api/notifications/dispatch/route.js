import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getDb } from '@/lib/db';
import { dispatchPush } from '@/lib/webPush';

const issuer = 'https://token.actions.githubusercontent.com';
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const audience = 'https://tubelock.vercel.app/api/notifications/dispatch';
export const maxDuration = 60;

export async function POST(request) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return new Response(null, { status: 401 });
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer, audience, algorithms: ['RS256'], maxTokenAge: '5m',
    });
    if (payload.repository_id !== '1375903710' || payload.ref !== 'refs/heads/main' ||
        !['transcode.yml', 'extract-audio-subtitles.yml'].some(file =>
          payload.workflow_ref === 'DoNuTll40/next-tubelock/.github/workflows/' + file + '@refs/heads/main')) {
      return new Response(null, { status: 403 });
    }
  } catch { return new Response(null, { status: 401 }); }
  if (!process.env.VAPID_PRIVATE_KEY) return new Response(null, { status: 503 });
  await dispatchPush(getDb());
  return new Response(null, { status: 204 });
}
