import { safeDescriptionImageSource, normalizeDescriptionDocument } from './descriptionDocument.mjs';
import { uploadFileDirectToSession } from './uploader.js';

const transferredFiles = new WeakMap();
const IMAGE_REQUEST_TIMEOUT_MS = 30_000;
const MAX_IMAGE_REQUEST_ATTEMPTS = 3;

async function imageUploadRequest(videoId, body) {
  for (let attempt = 1; ; attempt++) {
    const signal = AbortSignal.timeout(IMAGE_REQUEST_TIMEOUT_MS);
    let response;
    let result;
    try {
      response = await fetch('/api/videos/' + videoId + '/description-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      result = await response.json().catch(() => null);
      if (response.ok && result) return result;
    } catch (error) {
      if (!signal.aborted) throw error;
    }

    const status = signal.aborted ? 504 : response.status;
    const error = new Error(result?.error || (status === 504
      ? 'หมดเวลารอ OneDrive กรุณาลองอัปโหลดภาพอีกครั้ง'
      : 'Unable to upload description image'));
    error.status = status;
    if (attempt >= MAX_IMAGE_REQUEST_ATTEMPTS || ![429, 503, 504].includes(status)) throw error;

    const retryAfter = response?.headers.get('Retry-After');
    const suggestedDelay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
    const delay = Number.isFinite(suggestedDelay) ? suggestedDelay : 1000 * 2 ** (attempt - 1);
    if (delay > 60_000) throw error;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, delay)));
  }
}

export async function uploadDescriptionImage(videoId, file, { onProgress } = {}) {
  const key = String(videoId);
  const details = { size: file.size, type: file.type, name: file.name };
  let transfers = transferredFiles.get(file);
  if (!transfers) {
    transfers = new Map();
    transferredFiles.set(file, transfers);
  }
  let assetId = transfers.get(key);
  if (!assetId) {
    const session = await imageUploadRequest(videoId, { action: 'session', ...details });
    if (!session.assetId || !session.uploadUrl) throw new Error('Unable to create an image upload session');
    try {
      await uploadFileDirectToSession(file, session.uploadUrl, { onProgress });
    } catch (error) {
      // The last fragment may have arrived even if its response was lost.
      const completed = await imageUploadRequest(videoId, { action: 'complete', ...details, assetId: session.assetId }).catch(() => null);
      if (completed?.image) return completed.image;
      throw error;
    }
    assetId = session.assetId;
    transfers.set(key, assetId);
  } else onProgress?.({ percent: 100, uploadedBytes: file.size, cached: true });
  const result = await imageUploadRequest(videoId, { action: 'complete', ...details, assetId }).catch(error => {
    if (error.status === 409) transfers.delete(key);
    throw error;
  });
  if (!result.image) throw new Error('Unable to verify description image');
  return result.image;
}

const stagedFiles = new WeakMap();
const STAGE_CONCURRENCY = 5;
export async function stageDescriptionImages({ videoId, document, albums, upload = uploadDescriptionImage, onProgress }) {
  if (!/^[1-9]\d*$/.test(String(videoId))) throw new Error('A video is required before uploading images');
  for (const album of albums) for (const image of album.images) {
    if (image.file) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(image.file.type) || image.file.size < 1) throw new Error('Use JPEG, PNG, WebP or GIF images');
    } else if (!safeDescriptionImageSource(image.src)) throw new Error('Upload local images before saving');
  }
  // Validate document structure/size and existing references before staging any bytes.
  normalizeDescriptionDocument({ document, albums: albums.map(album => ({ ...album, images: album.images.map(image => {
    const { file, thumbSrc: _thumbSrc, ...rest } = image;
    return file ? { ...rest, src: `/api/videos/${videoId}/description-images/${'0'.repeat(64)}.jpg` } : rest;
  }) })) }, { videoId });
  const jobs = [];
  for (const album of albums) for (const image of album.images) if (image.file) jobs.push(image);
  const videoKey = String(videoId);
  const totalBytes = jobs.reduce((sum, { file }) => sum + file.size, 0);
  const startedAt = performance.now();
  const results = new Map();
  let uploadedBytes = 0;
  let remainingBytes = totalBytes;
  let transferredBytes = 0;
  let completed = 0;
  let failed = 0;
  let cursor = 0;
  let firstError;
  const report = () => {
    if (!onProgress) return;
    const elapsedSeconds = Math.max(1, (performance.now() - startedAt) / 1000);
    const bytesPerSecond = Math.round(transferredBytes / elapsedSeconds);
    onProgress({
      completed,
      failed,
      total: jobs.length,
      uploadedBytes,
      totalBytes,
      fraction: totalBytes ? uploadedBytes / totalBytes : 1,
      bytesPerSecond,
      etaSeconds: remainingBytes > 0 && bytesPerSecond > 0 ? Math.ceil(remainingBytes / bytesPerSecond) : null,
    });
  };
  report();
  const stageNext = async () => {
    while (cursor < jobs.length) {
      const image = jobs[cursor++];
      const { file } = image;
      let cache = stagedFiles.get(file);
      if (!cache) { cache = new Map(); stagedFiles.set(file, cache); }
      let result = cache.get(videoKey);
      let fileBytes = 0;
      const recordBytes = (bytes, countedAsTransfer) => {
        const added = Math.max(0, Math.min(file.size, bytes) - fileBytes);
        fileBytes += added;
        uploadedBytes += added;
        remainingBytes -= added;
        if (countedAsTransfer) transferredBytes += added;
      };
      try {
        if (!result) {
          result = Promise.resolve(upload(videoId, file, {
            onProgress: ({ uploadedBytes: bytes, percent = 0, cached = false } = {}) => {
              const fallback = Number.isFinite(percent) ? Math.round(file.size * percent / 100) : 0;
              recordBytes(Number.isFinite(bytes) ? bytes : fallback, !cached);
              report();
            },
          }));
          cache.set(videoKey, result);
        }
        results.set(image, await result);
        recordBytes(file.size, false);
        completed += 1;
      } catch (error) {
        if (cache.get(videoKey) === result) cache.delete(videoKey);
        firstError ??= error;
        remainingBytes -= file.size - fileBytes;
        failed += 1;
      }
      report();
    }
  };
  const progressTimer = onProgress && jobs.length ? setInterval(report, 1000) : undefined;
  try {
    await Promise.all(Array.from({ length: Math.min(STAGE_CONCURRENCY, jobs.length) }, stageNext));
  } finally {
    clearInterval(progressTimer);
  }
  if (failed) {
    const detail = firstError?.message ? ` (${firstError.message})` : '';
    throw new Error(`อัปโหลดไม่สำเร็จ ${failed} จาก ${jobs.length} ภาพ${detail} กดเสร็จสิ้นเพื่อลองอีกครั้ง`, { cause: firstError });
  }
  const nextAlbums = [];
  for (const album of albums) {
    const images = [];
    for (const image of album.images) {
      const { file, thumbSrc: _thumbSrc, ...rest } = image;
      if (!file) { images.push({ ...rest }); continue; }
      images.push({ ...rest, ...results.get(image), alt: image.alt || '', name: image.name || file.name });
    }
    nextAlbums.push({ ...album, images });
  }
  return normalizeDescriptionDocument({ document, albums: nextAlbums }, { videoId });
}
