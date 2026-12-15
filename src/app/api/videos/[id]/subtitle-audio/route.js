import { accessError, getSessionUserId, isAdmin } from '@/lib/access';
import { getDb } from '@/lib/db';
import { getGraphToken, getUserDriveId } from '@/lib/onedriveServer';
import { decodeVideoSlug } from '@/lib/videoUtils';

const headers = { 'Cache-Control': 'private, no-store' };
const MAX_RANGE_BYTES = 2 * 1024 * 1024;

function unavailable(status) {
  return new Response(null, { status, headers });
}

// The subtitle worker stores the speech track separately from the HLS renditions.
// Only editors may read it. Never forward Graph credentials or signed URLs.
export async function GET(request, { params }) {
  try {
    const id = decodeVideoSlug((await params).id);
    if (!Number.isSafeInteger(id) || id <= 0) return unavailable(400);
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') || '');
    if (!range) return unavailable(416);
    const start = Number(range[1]);
    let end = Number(range[2]);
    if (!Number.isSafeInteger(end) || end < start || end - start >= MAX_RANGE_BYTES) {
      return unavailable(416);
    }

    const sql = getDb();
    const userId = await getSessionUserId(sql);
    if (userId == null) return accessError(401);
    const [video] = await sql`
      SELECT id FROM videos
      WHERE id = ${id} AND (${isAdmin(userId)} OR user_id = ${userId})
      LIMIT 1
    `;
    if (!video) return accessError(404);

    const token = await getGraphToken();
    const drive = encodeURIComponent(await getUserDriveId(token));
    const url = `https://graph.microsoft.com/v1.0/drives/${drive}/root:/streams/stream_vid_${id}/audio.mp3?select=size,@microsoft.graph.downloadUrl`;
    const options = { cache: 'no-store', signal: request.signal };
    const meta = await fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!meta.ok) return unavailable(meta.status === 404 ? 404 : 502);
    const { size, '@microsoft.graph.downloadUrl': downloadUrl } = await meta.json();
    if (!Number.isSafeInteger(size) || !downloadUrl?.startsWith('https://')) return unavailable(502);
    if (start >= size) return unavailable(416);
    end = Math.min(end, size - 1);

    const audio = await fetch(downloadUrl, {
      ...options,
      headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
    });
    const contentRange = `bytes ${start}-${end}/${size}`;
    const partial = audio.status === 206 && audio.headers.get('content-range') === contentRange;
    const whole = audio.status === 200 && start === 0 && end === size - 1;
    if ((!partial && !whole) || Number(audio.headers.get('content-length')) !== end - start + 1) {
      await audio.body?.cancel();
      return unavailable(502);
    }
    return new Response(audio.body, {
      status: 206,
      headers: {
        ...headers,
        'Content-Type': 'audio/mpeg',
        'Content-Range': contentRange,
        'Content-Length': String(end - start + 1),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return unavailable(502);
  }
}
