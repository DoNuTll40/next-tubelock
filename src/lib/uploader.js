import { readSourceTracks } from './sourceTracks.mjs';
import { retryDelay, uploadPolicy } from './uploadConcurrency.mjs';
import { classifyResolution } from './videoUtils.js';

/**
 * Multiple of 320 KiB required by Microsoft Graph createUploadSession
 * 320 * 1024 * 32 = 10,485,760 bytes (~10 MB)
 */
const CHUNK_SIZE = 320 * 1024 * 32;

/**
 * Extract client-side video metadata (duration, dimensions, resolution, thumbnail and sampled fps)
 * Safely skips on Mobile to avoid Android ContentResolver stream lock (NotReadableError)
 */
export async function extractVideoMetadata(file) {
  const isMobile = typeof navigator !== 'undefined' && (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints && navigator.maxTouchPoints > 1)
  );

  if (isMobile) {
    return {
      duration: 0,
      width: 0,
      height: 0,
      resolution: 'Original / Auto',
      fps: 0,
      thumbnailDataUrl: null,
      thumbnailOptions: [],
    };
  }

  const [preview, tracks] = await Promise.all([
    capturePreview(file),
    readSourceTracks(file).catch(() => ({})),
  ]);
  const width = tracks.width || preview.width;
  const height = tracks.height || preview.height;
  return {
    ...preview, ...tracks, width, height,
    duration: Number.isFinite(tracks.duration) && tracks.duration > 0
      ? tracks.duration : Number.isFinite(preview.duration) ? preview.duration : 0,
    resolution: width && height ? classifyResolution(width, height) : '',
  };
}

function capturePreview(file) {
  let timeoutId;

  return new Promise((resolve) => {
    let isResolved = false;

    const cleanup = (video, blobUrl) => {
      try {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        if (video) {
          video.src = '';
          video.remove();
        }
      } catch (_) {}
    };

    const safeResolve = (data, video, blobUrl) => {
      if (isResolved) return;
      isResolved = true;
      if (timeoutId) clearTimeout(timeoutId);
      cleanup(video, blobUrl);
      resolve(data);
    };

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');

    let blobUrl = '';
    try {
      blobUrl = URL.createObjectURL(file);
      video.src = blobUrl;
    } catch (err) {
      safeResolve({
        duration: 0,
        width: 0,
        height: 0,
        resolution: 'Original / Auto',
        thumbnailDataUrl: null,
        thumbnailOptions: [],
      }, video, blobUrl);
      return;
    }

    // 3. Timeout Fallback: 3.5 seconds so 3-segment capture finishes cleanly
    timeoutId = setTimeout(() => {
      safeResolve({
        duration: 0,
        width: 0,
        height: 0,
        resolution: 'Original / Auto',
        thumbnailDataUrl: null,
        thumbnailOptions: [],
      }, video, blobUrl);
    }, 3500);

    video.onloadedmetadata = () => {
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      const duration = video.duration || 0;
      const resolution = (width && height)
        ? classifyResolution(width, height)
        : 'Original / Auto';

      const total = Math.max(1, duration || 1);
      const targets = [
        { id: 'seg_1', label: 'ช่วงต้น', timeSec: Math.min(Math.max(0.2, total * 0.15), Math.max(0.2, total - 0.3)) },
        { id: 'seg_2', label: 'ช่วงกลาง', timeSec: Math.min(Math.max(0.4, total * 0.5), Math.max(0.4, total - 0.2)) },
        { id: 'seg_3', label: 'ช่วงท้าย', timeSec: Math.min(Math.max(0.6, total * 0.85), Math.max(0.6, total - 0.1)) },
      ];
      const capturedOptions = [];
      let stepIndex = 0;

      const finishCapture = () => {
        const preferred = capturedOptions[1] || capturedOptions[0] || null;
        safeResolve({
          duration,
          width,
          height,
          resolution,
          thumbnailDataUrl: preferred?.dataUrl || null,
          thumbnailOptions: capturedOptions,
        }, video, blobUrl);
      };

      let seekTimeout = setTimeout(finishCapture, 2200);

      video.onseeked = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.min(640, video.videoWidth || 640);
          canvas.height = Math.round(canvas.width * ((video.videoHeight || 360) / (video.videoWidth || 640)));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          const currentTarget = targets[stepIndex];
          capturedOptions.push({
            id: currentTarget.id,
            label: currentTarget.label,
            timeSec: Math.round(currentTarget.timeSec),
            dataUrl,
          });
        } catch (e) {
          console.warn('Canvas thumbnail capture error:', e);
        }

        stepIndex += 1;
        if (stepIndex < targets.length && !isResolved) {
          try {
            video.currentTime = targets[stepIndex].timeSec;
          } catch (_) {
            clearTimeout(seekTimeout);
            finishCapture();
          }
        } else {
          clearTimeout(seekTimeout);
          finishCapture();
        }
      };

      try {
        video.currentTime = targets[0].timeSec;
      } catch (_) {
        clearTimeout(seekTimeout);
        finishCapture();
      }
    };

    video.onerror = () => {
      safeResolve({
        duration: 0,
        width: 0,
        height: 0,
        resolution: 'Original / Auto',
        thumbnailDataUrl: null,
        thumbnailOptions: [],
      }, video, blobUrl);
    };

    // 1. Force load() for mobile browsers (iOS Safari / Android Chrome)
    try {
      video.load();
    } catch (_) {}
  });
}

/**
 * Upload single chunk to Microsoft Graph uploadUrl via XMLHttpRequest
 */
function uploadChunkXHR(uploadUrl, chunkBlob, rangeHeader, onProgress, xhrRef) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (xhrRef) xhrRef.current = xhr;

    xhr.open('PUT', uploadUrl, true);
    xhr.withCredentials = false;
    xhr.setRequestHeader('Content-Range', rangeHeader);

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          onProgress(e.loaded);
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status === 200 || xhr.status === 201 || xhr.status === 202) {
        let parsed = null;
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch (_) {
          parsed = xhr.responseText;
        }
        resolve({ status: xhr.status, data: parsed });
      } else {
        reject(new Error(`HTTP ${xhr.status}: ${xhr.responseText || xhr.statusText}`));
      }
    };

    xhr.onerror = () => reject(new Error('การเชื่อมต่อถูกตัด (Network Disconnected)'));
    xhr.onabort = () => reject(new Error('ยกเลิกการอัปโหลด (Upload Aborted)'));
    xhr.ontimeout = () => reject(new Error('หมดเวลาส่งข้อมูล (Upload Timeout)'));
    xhr.timeout = 180000; // 3 minutes timeout per chunk
    xhr.send(chunkBlob);
  });
}

/**
 * Upload a File object directly to a Microsoft Graph Upload Session URL in 10MB chunks.
 */
export async function uploadFileDirectToSession(file, uploadUrl, options = {}) {
  const {
    onProgress = () => {},
    onLog = () => {},
    xhrRef = { current: null },
  } = options;

  const fileSize = file.size;
  const effectiveChunkSize = Math.min(CHUNK_SIZE, fileSize);
  let start = 0;
  let chunkIndex = 1;
  const totalChunks = Math.max(1, Math.ceil(fileSize / effectiveChunkSize));
  const uploadStartTime = Date.now();
  let lastDriveItem = null;

  while (start < fileSize) {
    const end = Math.min(start + CHUNK_SIZE, fileSize) - 1;
    const chunkBlob = file.slice(start, end + 1);
    const chunkBuffer = await chunkBlob.arrayBuffer();
    const contentRange = `bytes ${start}-${end}/${fileSize}`;

    let success = false;
    let attempts = 0;

    while (!success && attempts < 3) {
      attempts++;
      try {
        const res = await uploadChunkXHR(
          uploadUrl,
          chunkBuffer,
          contentRange,
          (chunkLoaded) => {
            const currentTotal = Math.min(start + chunkLoaded, fileSize);
            const pct = Math.min(99, Math.round((currentTotal / fileSize) * 100));
            const elapsedSec = Math.max(0.1, (Date.now() - uploadStartTime) / 1000);
            const speedBytesPerSec = currentTotal / elapsedSec;
            const speedMBs = (speedBytesPerSec / (1024 * 1024)).toFixed(1);
            const speedMbps = ((speedBytesPerSec * 8) / (1000 * 1000)).toFixed(1);
            const remainingBytes = Math.max(0, fileSize - currentTotal);
            const etaSec = speedBytesPerSec > 0 ? Math.round(remainingBytes / speedBytesPerSec) : 0;

            onProgress({
              percent: pct,
              uploadedBytes: currentTotal,
              currentMB: (currentTotal / (1024 * 1024)).toFixed(1),
              totalMB: (fileSize / (1024 * 1024)).toFixed(1),
              speedMBs,
              speedMbps,
              etaSec,
              chunkIndex,
              totalChunks,
            });
          },
          xhrRef
        );

        if (res.status === 200 || res.status === 201) {
          lastDriveItem = res.data;
        }
        success = true;
      } catch (err) {
        if (err.message.includes('ยกเลิกการอัปโหลด')) {
          throw err;
        }
        if (attempts >= 3) {
          throw new Error(`[ก้อนที่ ${chunkIndex}/${totalChunks}] การส่งข้อมูลล้มเหลว: ${err.message}`);
        }
        onLog(`⚠️ ก้อนที่ ${chunkIndex} เกิดปัญหา กำลังลองใหม่ (${attempts}/3)...`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }

    start = end + 1;
    chunkIndex++;
  }

  onProgress({
    percent: 100,
    uploadedBytes: fileSize,
    currentMB: (fileSize / (1024 * 1024)).toFixed(1),
    totalMB: (fileSize / (1024 * 1024)).toFixed(1),
    speedMBs: '0',
    speedMbps: '0',
    etaSec: 0,
    chunkIndex: totalChunks,
    totalChunks,
  });

  return { driveItem: lastDriveItem };
}

/**
 * Main Direct Resumable Chunked Uploader
 */
export async function uploadVideoFile(file, options = {}) {
  const {
    targetFolder = '/Videos',
    onProgress = () => {},
    onLog = () => {},
    xhrRef = { current: null },
  } = options;

  onLog(`เริ่มกระบวนการ: ตรวจสอบและดึงข้อมูลไฟล์ "${file.name}"...`);

  // Step 1: Client Metadata
  const meta = await extractVideoMetadata(file);
  onLog(`ขนาดภาพ: ${meta.width}x${meta.height} [${meta.resolution}] • ความยาว: ${Math.round(meta.duration)} วินาที`);

  // Step 2: Open Upload Session with server
  onLog(`ขอเปิด Upload Session กับ Microsoft Graph (โฟลเดอร์: ${targetFolder})...`);
  const sessionRes = await fetch('/api/upload/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      fileSize: file.size,
      targetFolder,
    }),
  });

  const sessionData = await sessionRes.json();
  if (!sessionRes.ok || !sessionData.success) {
    throw new Error(sessionData.error || 'สร้าง Upload Session ไม่สำเร็จ');
  }

  const { uploadUrl } = sessionData;
  onLog(`เชื่อมต่อ Microsoft Cloud สำเร็จ! เริ่มส่งข้อมูลแบบแบ่งส่วน (Chunk Size: 10MB)...`);

  // Step 3: Chunk Loop
  const { driveItem: lastDriveItem } = await uploadFileDirectToSession(file, uploadUrl, {
    onProgress,
    onLog,
    xhrRef,
  });

  onLog(`🎉 ส่งข้อมูลเข้า OneDrive 100% เรียบร้อยแล้ว! กำลังบันทึกลงคลังข้อมูล TubeLock...`);

  // Step 4: Register in Neon PostgreSQL
  const itemId = lastDriveItem?.id || sessionData.folderId;
  const completeRes = await fetch('/api/upload/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      itemId: lastDriveItem?.id,
      targetFolder,
      clientMeta: {
        fileName: file.name,
        fileSize: file.size,
        duration: meta.duration,
        resolution: meta.resolution,
        fps: meta.fps || 0,
        codec: meta.codec || '',
        thumbnailUrl: meta.thumbnailDataUrl || '',
      },
    }),
  });

  const completeData = await completeRes.json();
  if (!completeRes.ok || !completeData.success) {
    onLog(`⚠️ บันทึกลงฐานข้อมูลไม่สมบูรณ์ แต่ไฟล์อยู่บน OneDrive แล้ว`);
  } else {
    onLog(`✅ บันทึกลงฐานข้อมูล Neon สำเร็จ! Video ID: ${completeData.video?.id}`);
  }

  return {
    success: true,
    video: completeData.video,
    driveItem: lastDriveItem,
    meta,
  };
}

const GRAPH_CHUNK_ALIGN = 327680; // 320 KiB (Microsoft Graph requirement)

/**
 * Resolve exact Microsoft Graph-aligned chunk size (< 60 MiB max).
 */
export function resolveUploadChunkBytes(chunkSizeMB) {
  const mb = Number(chunkSizeMB);
  if (mb >= 59) return 188 * GRAPH_CHUNK_ALIGN; // 58.75 MiB (safely under 60 MiB hard cap)
  if (mb >= 50) return 160 * GRAPH_CHUNK_ALIGN; // 50.00 MiB
  if (mb >= 20) return 64 * GRAPH_CHUNK_ALIGN;  // 20.00 MiB
  return 32 * GRAPH_CHUNK_ALIGN;                // 10.00 MiB
}

/**
 * Format byte count with 2-decimal GB precision for detailed upload telemetry.
 */
export function formatDetailedBytes(bytes) {
  const num = Math.max(0, Number(bytes) || 0);
  if (num === 0) return '0 MB';
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (num >= gib) return `${(num / gib).toFixed(2)} GB`;
  if (num >= mib) return `${(num / mib).toFixed(1)} MB`;
  if (num >= 1024) return `${(num / 1024).toFixed(0)} KB`;
  return `${num} B`;
}

/**
 * Format elapsed / remaining seconds into crisp Thai duration text.
 */
export function formatThaiDurationClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 1) return '< 1 วิ';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} ชม. ${m} น.` : `${h} ชม.`;
  if (m > 0) return s > 0 ? `${m} น. ${s} วิ` : `${m} นาที`;
  return `${s} วิ`;
}

async function queryNextExpectedOffset(uploadUrl) {
  try {
    const res = await fetch(uploadUrl, { method: 'GET' });
    if (!res.ok) return null;
    const data = await res.json();
    const ranges = data?.nextExpectedRanges;
    if (Array.isArray(ranges) && ranges.length > 0) {
      const firstStart = Number(String(ranges[0]).split('-')[0]);
      if (Number.isFinite(firstStart) && firstStart >= 0) {
        return firstStart;
      }
    }
  } catch {
    // ignore probe failure
  }
  return null;
}

/**
 * High-Throughput Parallel Multi-Part Uploader to Microsoft Graph OneDrive.
 * - Sends Blob slices directly (zero arrayBuffer() RAM copies)
 * - Runs N independent sequential OneDrive Upload Sessions in parallel
 * - Auto-retries transient chunk errors with Graph nextExpectedRanges recovery
 * - Computes smoothed instant speed (4s rolling window), average speed, accurate ETA, elapsed time, and per-lane stats
 */
export async function uploadFileParallelToOneDrive(file, parts, options = {}) {
  const {
    auto = false,
    chunkSizeMB = 50,
    onProgress = () => {},
    onLog = () => {},
    activeXhrsRef = { current: new Set() },
    isAborted = () => false,
    maxRetries = 4,
    progressThrottleMs = 180,
  } = options;

  if (!file || !Array.isArray(parts) || parts.length === 0) {
    throw new Error('ข้อมูล Upload Session ไม่ถูกต้อง');
  }

  const policy = uploadPolicy(parts.length, auto, chunkSizeMB);
  const chunkSizeBytes = resolveUploadChunkBytes(chunkSizeMB);
  const totalBytes = file.size;
  const totalChunks = parts.reduce(
    (sum, p) => sum + Math.max(1, Math.ceil(p.size / chunkSizeBytes)),
    0
  );

  const startTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const speedWindow = [{ t: startTimeMs, bytes: 0 }];
  let lastEmitMs = 0;

  const laneStates = parts.map((part) => ({
    index: part.index,
    name: part.name,
    totalBytes: part.size,
    committedBytes: 0,
    inFlightBytes: 0,
    uploadedBytes: 0,
    completedChunks: 0,
    totalChunks: Math.max(1, Math.ceil(part.size / chunkSizeBytes)),
    percent: 0,
    speedMBs: '0.0',
    status: 'queued',
    lastSampleT: startTimeMs,
    lastSampleBytes: 0,
  }));

  // One pending job per session. Release the slot after every PUT so queued
  // parts can advance without sending concurrent ranges to the same session.
  const queue = [];
  let busy = 0;
  let pausedUntil = 0;
  let stopped = false;
  const pump = () => {
    if (stopped || isAborted()) {
      for (const job of queue.splice(0)) job.reject(new Error('UPLOAD_CANCELLED_BY_USER'));
      return;
    }
    if (Date.now() < pausedUntil) return;
    while (queue.length && busy < policy.limit) {
      busy++;
      queue.shift().resolve();
    }
  };
  const acquire = () => new Promise((resolve, reject) => {
    queue.push({ resolve, reject });
    pump();
  });
  const release = () => {
    busy--;
    pump();
  };

  const abortAllActiveXhrs = () => {
    const set = activeXhrsRef?.current;
    if (!set) return;
    for (const xhr of Array.from(set)) {
      try {
        xhr.abort();
      } catch {}
    }
    set.clear();
  };

  const emitProgress = (force = false) => {
    if (stopped || isAborted()) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastEmitMs < progressThrottleMs) return;
    lastEmitMs = now;

    let uploadedBytes = 0;
    let completedChunks = 0;
    let activeLanes = 0;
    for (let i = 0; i < laneStates.length; i++) {
      const ls = laneStates[i];
      ls.uploadedBytes = Math.min(ls.totalBytes, ls.committedBytes + ls.inFlightBytes);
      ls.percent = ls.totalBytes > 0 ? Math.min(100, Math.round((ls.uploadedBytes / ls.totalBytes) * 100)) : 100;
      uploadedBytes += ls.uploadedBytes;
      completedChunks += ls.completedChunks;
      if (ls.status === 'uploading') activeLanes += 1;
    }

    // Update 4-second rolling window for responsive instant throughput & smooth ETA
    speedWindow.push({ t: now, bytes: uploadedBytes });
    const windowStartCutoff = now - 4000;
    while (speedWindow.length > 2 && speedWindow[0].t < windowStartCutoff) {
      speedWindow.shift();
    }

    const elapsedSec = Math.max(0.1, (now - startTimeMs) / 1000);
    const avgBytesPerSec = uploadedBytes / elapsedSec;

    const oldest = speedWindow[0];
    const windowDtSec = Math.max(0.2, (now - oldest.t) / 1000);
    const windowBytesPerSec = Math.max(0, (uploadedBytes - oldest.bytes) / windowDtSec);
    const effectiveBytesPerSec =
      elapsedSec > 1.2 && windowBytesPerSec > 0
        ? windowBytesPerSec
        : avgBytesPerSec;

    const speedMBsNum = effectiveBytesPerSec / (1024 * 1024);
    const avgSpeedMBsNum = avgBytesPerSec / (1024 * 1024);
    const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
    const etaSeconds =
      effectiveBytesPerSec > 0 ? Math.round(remainingBytes / effectiveBytesPerSec) : 0;

    const percentExact =
      totalBytes > 0 ? Math.min(100, Number(((uploadedBytes / totalBytes) * 100).toFixed(1))) : 100;

    onProgress({
      percent: Math.min(100, Math.round(percentExact)),
      percentExact,
      uploadedBytes,
      remainingBytes,
      totalBytes,
      speedMBs: speedMBsNum.toFixed(1),
      speedMbps: Math.round(speedMBsNum * 8),
      avgSpeedMBs: avgSpeedMBsNum.toFixed(1),
      elapsedSeconds: Math.floor(elapsedSec),
      etaSeconds,
      currentChunk: Math.min(totalChunks, completedChunks + activeLanes),
      completedChunks,
      totalChunks: auto ? completedChunks + laneStates.reduce((n, l) =>
        n + Math.ceil((l.totalBytes - l.committedBytes) / resolveUploadChunkBytes(policy.chunkMB)), 0) : totalChunks,
      auto,
      parallelLanes: policy.limit,
      activeLanes,
      chunkSizeMB: policy.chunkMB,
      lanes: laneStates.map((ls) => ({
        index: ls.index,
        name: ls.name,
        uploadedBytes: ls.uploadedBytes,
        totalBytes: ls.totalBytes,
        percent: ls.percent,
        speedMBs: ls.speedMBs,
        status: ls.status,
      })),
    });
  };

  const uploadSinglePart = async (part, laneIdx) => {
    const lane = laneStates[laneIdx];
    let offset = 0;

    while (offset < part.size) {
      if (stopped || isAborted()) {
        throw new Error('UPLOAD_CANCELLED_BY_USER');
      }

      lane.status = 'queued';
      await acquire();
      const end = Math.min(offset + resolveUploadChunkBytes(policy.chunkMB), part.size) - 1;
      const chunkLen = end - offset + 1;
      const blobSlice = file.slice(part.startByte + offset, part.startByte + end + 1);
      const rangeHeader = `bytes ${offset}-${end}/${part.size}`;

      let chunkDone = false;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (isAborted()) throw new Error('UPLOAD_CANCELLED_BY_USER');

        if (attempt > 1) await acquire();
        if (stopped || isAborted()) throw new Error('UPLOAD_CANCELLED_BY_USER');
        lane.status = 'uploading';
        lane.lastSampleT = performance.now();
        lane.lastSampleBytes = lane.committedBytes;
        lane.inFlightBytes = 0;

        try {
          await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            activeXhrsRef.current?.add(xhr);

            xhr.open('PUT', part.uploadUrl, true);
            xhr.withCredentials = false;
            xhr.setRequestHeader('Content-Range', rangeHeader);

            xhr.upload.onprogress = (e) => {
              if (!e.lengthComputable || isAborted()) return;
              const loaded = Math.min(chunkLen, e.loaded);
              lane.inFlightBytes = loaded;
              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const dt = (now - lane.lastSampleT) / 1000;
              if (dt >= 0.75) {
                const curBytes = lane.committedBytes + loaded;
                const bps = Math.max(0, (curBytes - lane.lastSampleBytes) / dt);
                lane.speedMBs = (bps / (1024 * 1024)).toFixed(1);
                lane.lastSampleT = now;
                lane.lastSampleBytes = curBytes;
              }
              emitProgress(false);
            };

            const cleanup = () => {
              activeXhrsRef.current?.delete(xhr);
            };

            xhr.onload = () => {
              cleanup();
              if (xhr.status === 200 || xhr.status === 201 || xhr.status === 202) {
                resolve();
              } else {
                const err = new Error(`Microsoft Graph ส่งคืนสถานะ (${xhr.status}): ${xhr.statusText}`);
                err.httpStatus = xhr.status;
                if (xhr.status === 429 || xhr.status === 503) {
                  err.retryMs = retryDelay(xhr.getResponseHeader('Retry-After')) || 5000;
                  if (Date.now() >= pausedUntil) policy.throttle(performance.now() - startTimeMs, err.retryMs);
                  pausedUntil = Math.max(pausedUntil, Date.now() + err.retryMs);
                }
                reject(err);
              }
            };

            xhr.onabort = () => {
              cleanup();
              reject(new Error('UPLOAD_CANCELLED_BY_USER'));
            };
            xhr.onerror = () => {
              cleanup();
              reject(new Error('การเชื่อมต่อกับ OneDrive ขัดข้อง'));
            };
            xhr.ontimeout = () => {
              cleanup();
              reject(new Error('หมดเวลาเชื่อมต่อกับ OneDrive'));
            };
            xhr.timeout = 240000;
            // Send Blob slice directly without copying into a JS ArrayBuffer!
            xhr.send(blobSlice);
          }).finally(release);

          lane.committedBytes = end + 1;
          lane.inFlightBytes = 0;
          lane.completedChunks += 1;
          offset = end + 1;
          chunkDone = true;
          emitProgress(true);
          break;
        } catch (err) {
          if (stopped || err.message === 'UPLOAD_CANCELLED_BY_USER' || isAborted()) {
            throw new Error('UPLOAD_CANCELLED_BY_USER');
          }

          lane.inFlightBytes = 0;

          if (attempt >= maxRetries) {
            lane.status = 'error';
            emitProgress(true);
            throw err;
          }

          lane.status = 'retrying';
          emitProgress(true);
          const backoffMs = Math.max(err.retryMs || 0, Math.min(6000, 1000 * Math.pow(2, attempt - 1)));
          onLog(
            `⚠️ เส้นทาง #${laneIdx + 1} สะดุด (${err.message}) — ลองใหม่ครั้งที่ ${attempt}/${maxRetries - 1} ใน ${backoffMs / 1000} วิ...`
          );
          const retryAt = Date.now() + backoffMs;
          while (Date.now() < Math.max(retryAt, pausedUntil)) {
            if (stopped || isAborted()) throw new Error('UPLOAD_CANCELLED_BY_USER');
            await new Promise(r => setTimeout(r, Math.min(500, Math.max(retryAt, pausedUntil) - Date.now())));
          }

          if (stopped || isAborted()) throw new Error('UPLOAD_CANCELLED_BY_USER');
          // Check OneDrive session state so already-committed chunks advance cleanly instead of 416
          const expectedNext = await queryNextExpectedOffset(part.uploadUrl);
          if (expectedNext != null && expectedNext > offset) {
            lane.committedBytes = Math.min(part.size, expectedNext);
            offset = expectedNext;
            lane.completedChunks++;
            chunkDone = true;
            emitProgress(true);
            break;
          }
        }
      }

      if (!chunkDone && offset <= end) {
        throw new Error(`ไม่สามารถอัปโหลดส่วนที่ ${laneIdx + 1} ได้ครบถ้วน`);
      }
    }

    lane.committedBytes = part.size;
    lane.inFlightBytes = 0;
    lane.percent = 100;
    lane.status = 'done';
    lane.speedMBs = '0.0';
    emitProgress(true);
  };

  // 1-second heartbeat keeps elapsed clock & smoothed throughput live during SharePoint commit pauses
  const heartbeat = setInterval(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const before = policy.limit;
    policy.sample(now - startTimeMs,
      laneStates.reduce((sum, l) => sum + l.committedBytes + l.inFlightBytes, 0),
      laneStates.filter(l => l.status !== 'done').length);
    if (before !== policy.limit) onLog('Auto • ปรับเป็น ' + policy.limit + ' เส้น');
    pump();
    if (!isAborted() && now - lastEmitMs >= 900) {
      emitProgress(true);
    }
  }, 1000);

  try {
    emitProgress(true);
    await Promise.all(parts.map((part, idx) => uploadSinglePart(part, idx)));
    emitProgress(true);
  } catch (err) {
    stopped = true;
    pump();
    abortAllActiveXhrs();
    throw err;
  } finally {
    clearInterval(heartbeat);
  }
}
