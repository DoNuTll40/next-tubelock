import { randomBytes } from 'node:crypto';
import { parseRichDescription } from './descriptionDocument.mjs';

export const descriptionImageFolder = id => `/description-images/video_${id}`;
const assetPattern = /^[a-f0-9]{64}\.(jpg|png|webp|gif)$/;
const mimeTypes = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const SIGNATURE_BYTES = 12;
const VERIFICATION_TIMEOUT_MS = 20_000;
function error(status, message, retryAfter) {
  return Response.json({ success: false, error: message }, {
    status,
    headers: retryAfter ? { ...headers, 'Retry-After': retryAfter } : headers,
  });
}

function verificationError(response) {
  void response.body?.cancel().catch(() => {});
  if (response.status === 429 || response.status === 503 || response.status === 504) {
    return error(response.status, 'OneDrive is temporarily unavailable', response.headers.get('Retry-After'));
  }
  return error(502, 'Unable to verify description image');
}

export function detectDescriptionImage(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())) return 'gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

async function readImageSignature(body) {
  const reader = body.getReader();
  const prefix = Buffer.alloc(SIGNATURE_BYTES);
  let offset = 0;
  try {
    while (offset < prefix.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const length = Math.min(value.length, prefix.length - offset);
      prefix.set(value.subarray(0, length), offset);
      offset += length;
    }
    return detectDescriptionImage(prefix.subarray(0, offset));
  } finally {
    // Fetch can leave cancellation pending when the upstream ignores Range.
    void reader.cancel().catch(() => {});
  }
}

// Inject dependencies in tests: no database, token, or network is opened at module load.
export function createDescriptionImageHandlers(deps) {
  const { getDb, getSessionUserId, isAdmin, canViewVideo, getGraphToken, getUserDriveId, createUploadSession, rateLimitResponse, fetch: graphFetch = globalThis.fetch } = deps;
  async function load(context) {
    const { id, assetId } = await context.params;
    if (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647 || (assetId && !assetPattern.test(assetId))) return { response: error(400, 'Invalid image identifier') };
    const sql = getDb();
    const userId = await getSessionUserId(sql);
    const [video] = await sql`SELECT id, user_id, visibility, status, description FROM videos WHERE id = ${Number(id)} LIMIT 1`;
    const owner = Boolean(video && userId != null && (isAdmin(userId) || Number(video.user_id) === Number(userId)));
    return { id, assetId, sql, userId, video, owner };
  }
  async function POST(request, context) {
    let verificationSignal;
    try {
      const state = await load(context);
      if (state.response) return state.response;
      const { id, sql, userId, video, owner } = state;
      if (userId == null) return error(401, 'Authentication required');
      if (!video || !owner) return error(404, 'Video not found');
      if (!request.headers.get('content-type')?.startsWith('application/json') || Number(request.headers.get('content-length')) > 8192) {
        return error(400, 'Invalid image upload request');
      }
      const upload = await request.json().catch(() => null);
      if (!Number.isSafeInteger(upload?.size) || upload.size < 1) return error(400, 'An image file is required');
      const extension = Object.keys(mimeTypes).find(key => mimeTypes[key] === upload.type);
      if (!extension) return error(400, 'Use a valid JPEG, PNG, WebP or GIF image');
      const { assetId, action } = upload;
      const creating = action === 'session';
      if (!creating && (action !== 'complete' || typeof assetId !== 'string' || !assetPattern.test(assetId) || !assetId.endsWith('.' + extension))) {
        return error(400, 'Invalid image upload request');
      }
      const limited = await rateLimitResponse(sql, 'descriptionImage', userId);
      if (limited) return limited;
      if (creating) {
        const assetId = randomBytes(32).toString('hex') + '.' + extension;
        const session = await createUploadSession(assetId, descriptionImageFolder(id));
        if (!session.uploadUrl) return error(502, 'Unable to create an image upload session');
        return Response.json({ assetId, uploadUrl: session.uploadUrl }, { headers });
      }
      const token = await getGraphToken();
      const driveId = await getUserDriveId(token);
      const itemUrl = 'https://graph.microsoft.com/v1.0/drives/' + encodeURIComponent(driveId) + '/root:' + descriptionImageFolder(id) + '/' + assetId + ':';
      // An explicit signal also prevents Next.js from deduplicating and teeing the download.
      verificationSignal = AbortSignal.timeout(VERIFICATION_TIMEOUT_MS);
      const requestOptions = { cache: 'no-store', signal: verificationSignal };
      const graphOptions = { ...requestOptions, headers: { Authorization: 'Bearer ' + token } };
      const stored = await graphFetch(itemUrl + '?$select=size,file,@microsoft.graph.downloadUrl', graphOptions);
      if (stored.status === 404) {
        void stored.body?.cancel().catch(() => {});
        return error(409, 'Image upload is incomplete');
      }
      if (!stored.ok) return verificationError(stored);
      const item = await stored.json();
      if (!item.file || item.size !== upload.size) return error(409, 'Image upload is incomplete');
      let downloadUrl = item['@microsoft.graph.downloadUrl'];
      let content;
      if (!downloadUrl) {
        content = await graphFetch(itemUrl + '/content', { ...graphOptions, redirect: 'manual' });
        if (content.status === 302) {
          downloadUrl = content.headers.get('Location');
          void content.body?.cancel().catch(() => {});
        }
      }
      if (downloadUrl) {
        const url = new URL(downloadUrl);
        if (url.protocol !== 'https:') return error(502, 'Unable to verify description image');
        content = await graphFetch(url.href, { ...requestOptions, headers: { Range: 'bytes=0-' + (SIGNATURE_BYTES - 1) } });
      }
      if (!content.ok || !content.body) return verificationError(content);
      if (await readImageSignature(content.body) !== extension) return error(400, 'Use a valid JPEG, PNG, WebP or GIF image');
      const src = '/api/videos/' + id + '/description-images/' + assetId;
      const name = String(upload.name || '').slice(0, 255);
      return Response.json({ success: true, image: { src, assetId, name, size: item.size } }, { headers });
    } catch {
      if (verificationSignal?.aborted) return error(504, 'OneDrive took too long to verify the image');
      return error(502, 'Unable to store description image');
    }
  }
  async function GET(request, context) {
    try {
      const state = await load(context);
      if (state.response) return state.response;
      const { id, assetId, video, userId, owner } = state;
      if (!assetId || !video || !canViewVideo(video, userId, userId != null && isAdmin(userId))) return error(404, 'Image not found');
      const src = `/api/videos/${id}/description-images/${assetId}`;
      const referenced = parseRichDescription(video.description)?.albums.some(album => album.images.some(image => image.src === src));
      if (!owner && (!referenced || (video.status && video.status !== 'READY'))) return error(404, 'Image not found');
      const token = await getGraphToken();
      const driveId = await getUserDriveId(token);
      const path = `${descriptionImageFolder(id)}/${assetId}`;
      const itemUrl = `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/root:${path}:`;
      const options = { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: request.signal };
      const size = new URL(request.url).searchParams.get('size');
      const thumbnailSize = size === 'strip' ? 'medium' : size === 'preview' ? 'large' : null;
      if (thumbnailSize) {
        const thumbnail = await graphFetch(`${itemUrl}/thumbnails/0/${thumbnailSize}/content`, options);
        const type = thumbnail.headers.get('Content-Type')?.split(';')[0];
        if (thumbnail.ok && thumbnail.body && Object.values(mimeTypes).includes(type)) {
          return new Response(thumbnail.body, { headers: { ...headers, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; sandbox" } });
        }
        if (!thumbnail.ok && ![400, 404, 415, 501].includes(thumbnail.status)) return verificationError(thumbnail);
        void thumbnail.body?.cancel().catch(() => {});
      }
      const response = await graphFetch(itemUrl + '/content', options);
      if (!response.ok || !response.body) return error(404, 'Image not found');
      // Stream bytes instead of redirecting: an expiring OneDrive URL would bypass video permissions.
      return new Response(response.body, { headers: { ...headers, 'Content-Type': mimeTypes[assetId.split('.').pop()], 'Content-Security-Policy': "default-src 'none'; sandbox" } });
    } catch { return error(502, 'Unable to load description image'); }
  }
  return { POST, GET };
}
