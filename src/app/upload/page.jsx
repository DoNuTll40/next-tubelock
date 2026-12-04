'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import {
  Upload,
  ArrowLeft,
  ArrowRight,
  ListOrdered,
  MoreHorizontal,
  Loader2,
  HardDrive,
} from 'lucide-react';
import {
  extractVideoMetadata,
  formatDetailedBytes,
  formatThaiDurationClock,
  uploadFileParallelToOneDrive,
} from '@/lib/uploader';
import { DESCRIPTION_TEXT_LIMIT, descriptionDocumentText, serializeDescriptionDocument } from '@/lib/descriptionDocument.mjs';
import { stageDescriptionImages } from '@/lib/descriptionImageUpload.mjs';
import {
  formatAspectRatio,
  detectResolutionLabel,
  detectCodecFromHeader,
  decodeUploadId,
  encodeUploadId,
} from '@/lib/videoUtils';
import {
  normalizeVideoLanguageCode,
  getVideoLanguage,
} from '@/lib/videoLanguages';

// Import Modular Studio Components
import StepIndicator from '@/components/upload/StepIndicator';
import StepDetails from '@/components/upload/StepDetails';
import StepSubtitles from '@/components/upload/StepSubtitles';
import StepRatingVision from '@/components/upload/StepRatingVision';
import StepPublish from '@/components/upload/StepPublish';
import UploadSidebar from '@/components/upload/UploadSidebar';
import UploadLogs from '@/components/upload/UploadLogs';

function formatDuration(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  if (!total) return '0:00';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  }
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function formatBytes(bytes) {
  return formatDetailedBytes(bytes);
}

export default function UploadPage() {
  const fileInputRef = useRef(null);
  const fileRef = useRef(null);
  const titleRef = useRef('');
  const descriptionRef = useRef('');
  const sourceLanguageRef = useRef('');
  const categoryRef = useRef('general');
  const tagsRef = useRef(['HLS', 'stream']);
  const selectedPlaylistIdsRef = useRef([]);
  const pollingTimerRef = useRef(null);

  // Refs for immediate OneDrive upload (parallel multi-part) & cancellation
  const activeXhrsRef = useRef(new Set());
  const activeUploadUrlsRef = useRef([]);
  const activeVideoIdRef = useRef(null);
  const uploadAbortedRef = useRef(false);

  // Active Wizard Step (1: Details, 2: Subtitles & AI, 3: Rating & Vision, 4: Summary & Publish)
  const [activeStep, setActiveStep] = useState(1);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const overflowMenuRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (overflowMenuRef.current && !overflowMenuRef.current.contains(e.target)) {
        setShowOverflowMenu(false);
      }
    };
    if (showOverflowMenu) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showOverflowMenu]);

  // Queue Count & Per-Account Storage Quota
  const [queueCount, setQueueCount] = useState(0);
  const [accountQuota, setAccountQuota] = useState(null);
  const [quotaLoading, setQuotaLoading] = useState(true);

  const loadAccountQuota = useCallback(async () => {
    try {
      const res = await fetch('/api/upload/quota', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json.quota) {
        setAccountQuota(json.quota);
      }
    } catch {
      // Non-fatal: server still enforces quota on session creation
    } finally {
      setQuotaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccountQuota();
  }, [loadAccountQuota]);

  // File & Source Metadata State
  const [isRestoring, setIsRestoring] = useState(true);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [sourceLanguage, setSourceLanguage] = useState('');
  const [category, setCategory] = useState('general');
  const [tags, setTags] = useState(['HLS', 'stream']);
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState([]);
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [thumbnailOptions, setThumbnailOptions] = useState([]);
  const [thumbnailStatus, setThumbnailStatus] = useState('waiting');
  const [isSavingThumbnail, setIsSavingThumbnail] = useState(false);
  const thumbnailRef = useRef('');
  const thumbnailOptionsRef = useRef([]);
  const isDispatchingThumbsRef = useRef(false);
  const hasAutoDispatchedThumbsRef = useRef(false);
  const [runnerSpecs, setRunnerSpecs] = useState(null);
  const runnerSpecsLoggedRef = useRef(false);

  // Step 2: Subtitles & AI State (AI Key & Model come from .env)
  const [subtitleMode, setSubtitleMode] = useState('auto');
  const [manualSubtitleFile, setManualSubtitleFile] = useState(null);
  const [customPrompt, setCustomPrompt] = useState('');
  const [subtitleStatus, setSubtitleStatus] = useState('waiting'); // 'waiting' | 'extracting' | 'processing' | 'paused_quota' | 'ready' | 'failed' | 'cancelled'
  const [subtitleMeta, setSubtitleMeta] = useState(null);
  const [isDispatchingSubtitles, setIsDispatchingSubtitles] = useState(false);
  const [generatedSubtitleSrt, setGeneratedSubtitleSrt] = useState('');
  const [subtitleTracks, setSubtitleTracks] = useState([]);

  // Step 3: Content Rating & Sprite Sheet Vision State
  const [contentRating, setContentRating] = useState('all');
  const [visibility, setVisibility] = useState('public'); // 'public' | 'unlisted' | 'private'
  const [spritePreviewUrl, setSpritePreviewUrl] = useState('');
  const [ratingCheckStatus, setRatingCheckStatus] = useState('pending');
  const [visionResult, setVisionResult] = useState(null);

  // GitHub Actions Pipeline Real-time State
  const [audioStatus, setAudioStatus] = useState('waiting'); // 'waiting' | 'extracting' | 'ready' | 'failed'
  const [spriteSheetStatus, setSpriteSheetStatus] = useState('waiting'); // 'waiting' | 'generating' | 'ready' | 'failed'

  const [fileDetails, setFileDetails] = useState({
    name: '',
    sizeFormatted: '0 MB',
    sizeBytes: 0,
    width: 0,
    height: 0,
    resolution: '',
    aspectRatio: '',
    durationSec: 0,
    durationFormatted: '0:00',
    approxBitrate: '0 Mbps',
    fps: 30,
    codec: 'h264',
    mimeType: 'video/mp4',
    lastModified: '',
  });

  // Chunk Size & Parallel Streams Configuration for OneDrive
  const [chunkSizeMB, setChunkSizeMB] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('tubelock_chunk_size');
        if (saved) {
          const num = parseInt(saved, 10);
          if ([10, 20, 50, 59].includes(num)) return num;
        }
      } catch (_) { }
    }
    return 50;
  });

  const [parallelLanes, setParallelLanes] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('tubelock_parallel_lanes');
        if (saved) {
          const num = parseInt(saved, 10);
          if ([1, 2, 4, 6].includes(num)) return num;
        }
      } catch (_) { }
    }
    return 4;
  });

  const handleSelectChunkSize = (size) => {
    setChunkSizeMB(size);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('tubelock_chunk_size', String(size));
      } catch (_) { }
    }
  };

  const handleSelectParallelLanes = (lanes) => {
    setParallelLanes(lanes);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('tubelock_parallel_lanes', String(lanes));
      } catch (_) { }
    }
  };

  // Upload Progress & Stats (Immediate Client -> OneDrive)
  const [isUploading, setIsUploading] = useState(false);
  const [isRawUploaded, setIsRawUploaded] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [uploadStats, setUploadStats] = useState({
    percent: 0,
    percentExact: 0,
    uploadedBytes: 0,
    remainingBytes: 0,
    totalBytes: 0,
    speedMBs: '0.0',
    speedMbps: 0,
    avgSpeedMBs: '0.0',
    elapsedSeconds: 0,
    etaSeconds: 0,
    currentChunk: 0,
    completedChunks: 0,
    totalChunks: 0,
    parallelLanes: 1,
    activeLanes: 0,
    chunkSizeMB: 50,
    lanes: [],
  });

  // Active Video & Transcoding State
  const [activeVideoId, setActiveVideoId] = useState(null);
  const [rawFileName, setRawFileName] = useState('');
  const [currentStatus, setCurrentStatus] = useState(null);
  const [transcodeProgress, setTranscodeProgress] = useState(0);
  const [stageDetail, setStageDetail] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [completedVideo, setCompletedVideo] = useState(null);
  const [isStartingPipeline, setIsStartingPipeline] = useState(false);
  const isStartingPipelineRef = useRef(false);
  const isDispatchingSpriteRef = useRef(false);

  // System Activity Logs & Live GitHub Worker Telemetry
  const [logs, setLogs] = useState([]);
  const [latestWorkerBySource, setLatestWorkerBySource] = useState({});
  const seenWorkerLogIdsRef = useRef(new Set());
  const [isDragOver, setIsDragOver] = useState(false);

  const addLog = useCallback((msg) => {
    const time = new Date().toLocaleTimeString('th-TH');
    setLogs((prev) => [...prev, `[${time}] ${msg}`]);
  }, []);

  const syncWorkerLogs = useCallback((workerLogs) => {
    if (!Array.isArray(workerLogs) || workerLogs.length === 0) return;
    const nextEntries = [];
    const latestMap = {};
    for (const entry of workerLogs) {
      if (!entry || !entry.message) continue;
      const src = entry.source || 'system';
      latestMap[src] = entry;
      const uid = entry.id || `${entry.ts || ''}_${src}_${entry.message}`;
      if (seenWorkerLogIdsRef.current.has(uid)) continue;
      seenWorkerLogIdsRef.current.add(uid);
      const timeLabel = entry.time || new Date().toLocaleTimeString('th-TH');
      const srcLabel = entry.label ? `[${entry.label}] ` : '';
      nextEntries.push(`[${timeLabel}] ${srcLabel}${entry.message}`);
    }
    if (Object.keys(latestMap).length > 0) {
      setLatestWorkerBySource((prev) => ({ ...prev, ...latestMap }));
    }
    if (nextEntries.length > 0) {
      setLogs((prev) => [...prev, ...nextEntries].slice(-200));
    }
  }, []);

  // Status Poller for all 3 GitHub Actions (Audio/Subtitles, Sprite/Rating, HLS Transcode)
  const startPollingStatus = useCallback(
    (videoId) => {
      if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);

      let revisions = {};
      let requestPending = false;
      let lastSubtitleSync = 0;
      pollingTimerRef.current = setInterval(async () => {
        if (requestPending || (typeof document !== 'undefined' && document.hidden)) return;
        requestPending = true;
        try {
          const params = new URLSearchParams();
          if (Date.now() - lastSubtitleSync >= 15000) {
            params.set('syncSubtitles', '1');
            lastSubtitleSync = Date.now();
          }
          if (revisions.subtitles) params.set('subtitlesRevision', revisions.subtitles);
          if (revisions.logs) params.set('logsRevision', revisions.logs);
          if (revisions.meta) params.set('metaRevision', revisions.meta);
          const res = await fetch(`/api/videos/${videoId}/status?${params}`);
          if (!res.ok) return;

          const data = await res.json();
          if (!data.success || !data.video) return;

          const vid = data.video;
          revisions = data.revisions || {};
          if (vid.status && vid.status !== 'UPLOADING') {
            setCurrentStatus(vid.status);
          }
          setTranscodeProgress(vid.transcodeProgress || 0);
          setStageDetail(vid.stageDetail || '');

          // Workflow #1: Audio & Subtitles status
          if (vid.audioStatus) setAudioStatus(vid.audioStatus);
          if (vid.subtitleStatus) setSubtitleStatus(vid.subtitleStatus);
          if (vid.subtitleMeta !== undefined) setSubtitleMeta(vid.subtitleMeta);
          if (typeof vid.subtitleSrt === 'string') setGeneratedSubtitleSrt(vid.subtitleSrt);
          if (Array.isArray(vid.subtitleTracks)) setSubtitleTracks(vid.subtitleTracks);

          // Workflow #2: Sprite Sheet Grid & Content Rating status
          if (vid.spriteStatus) setSpriteSheetStatus(vid.spriteStatus);
          if (vid.spritePreviewUrl) setSpritePreviewUrl(vid.spritePreviewUrl);
          if (vid.ratingCheckStatus) setRatingCheckStatus(vid.ratingCheckStatus);
          if (vid.visionAnalysis) {
            setVisionResult(vid.visionAnalysis);
          }
          if (vid.ratingCheckStatus === 'AI_AUTO_SELECTED' && vid.contentRating) {
            setContentRating(vid.contentRating);
          }

          if (vid.runnerSpecs) {
            setRunnerSpecs(vid.runnerSpecs);
            if (!runnerSpecsLoggedRef.current) {
              runnerSpecsLoggedRef.current = true;
              addLog(
                `🖥️ สเปกเครื่อง GitHub Actions: ${vid.runnerSpecs.cpuModel} (${vid.runnerSpecs.cpuCores} Cores) • RAM: ${vid.runnerSpecs.totalRamGb} • ${vid.runnerSpecs.osName}`
              );
            }
          }

          if (Array.isArray(vid.workerLogs)) {
            syncWorkerLogs(vid.workerLogs);
          }

          if (vid.thumbnailStatus) setThumbnailStatus(vid.thumbnailStatus);
          if (Array.isArray(vid.thumbnailOptions) && vid.thumbnailOptions.length > 0) {
            setThumbnailOptions(vid.thumbnailOptions);
            thumbnailOptionsRef.current = vid.thumbnailOptions;
          }
          if (vid.thumbnailUrl && (!vid.thumbnailUrl.startsWith('/streams/') || !thumbnailRef.current)) {
            setThumbnailUrl(vid.thumbnailUrl);
            thumbnailRef.current = vid.thumbnailUrl;
          }
          if (vid.duration > 0) {
            setFileDetails((prev) => ({
              ...prev,
              durationSec: prev.durationSec || vid.duration,
              durationFormatted: prev.durationSec ? prev.durationFormatted : formatDuration(vid.duration),
              resolution: prev.resolution || vid.resolution,
              fps: prev.fps || vid.fps,
              codec: prev.codec || vid.codec,
            }));
          }

          const isSubStillRunning =
            vid.subtitleStatus === 'extracting' ||
            vid.subtitleStatus === 'processing' ||
            vid.audioStatus === 'extracting';
          const isRatingStillRunning = vid.ratingCheckStatus === 'analyzing' || vid.spriteStatus === 'generating';
          const isThumbStillRunning = vid.thumbnailStatus === 'generating';

          if (vid.status === 'READY') {
            setCompletedVideo(vid);
            if (vid.transcodeProgress >= 100 && !isSubStillRunning && !isRatingStillRunning && !isThumbStillRunning) {
              clearInterval(pollingTimerRef.current);
              addLog(`🎉 การประมวลผลวิดีโอ "${vid.title}" เสร็จสมบูรณ์ครบทุกขั้นตอน 100%!`);
            }
          } else if (vid.status === 'FAILED') {
            if (!isSubStillRunning && !isRatingStillRunning && !isThumbStillRunning) {
              clearInterval(pollingTimerRef.current);
            }
            setErrorMsg(vid.errorMessage || 'การประมวลผลล้มเหลวใน GitHub Actions');
            addLog(`❌ การแปลงไฟล์ล้มเหลว: ${vid.errorMessage || 'ไม่ทราบสาเหตุ'}`);
          }
        } catch (err) {
          console.warn('Status poll error:', err.message);
        } finally {
          requestPending = false;
        }
      }, 3000);
    },
    [addLog, syncWorkerLogs]
  );

  useEffect(() => {
    return () => {
      if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);
    };
  }, []);

  // Persist draft metadata or chosen thumbnail immediately to Neon DB (+ OneDrive poster.jpg sync)
  const persistVideoPatch = useCallback(async (videoId, patch) => {
    if (!videoId || !patch) return null;
    try {
      const res = await fetch(`/api/videos/${videoId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }, []);

  async function saveDescription(value, { onProgress } = {}) {
    if (descriptionDocumentText(value.document).length > DESCRIPTION_TEXT_LIMIT) {
      throw new Error(`คำอธิบายยาวเกิน ${DESCRIPTION_TEXT_LIMIT.toLocaleString()} ตัวอักษร`);
    }
    const videoId = activeVideoIdRef.current;
    const hasFiles = value.albums.some(album => album.images.some(image => image.file));
    if (hasFiles && !videoId) throw new Error('รอให้ระบบสร้างงานอัปโหลดวิดีโอก่อน แล้วกดเสร็จสิ้นอีกครั้ง');
    const staged = hasFiles ? await stageDescriptionImages({ videoId, ...value, onProgress }) : value;
    if (videoId !== activeVideoIdRef.current) throw new Error('งานอัปโหลดเปลี่ยนระหว่างเก็บคำอธิบาย กรุณาลองใหม่');
    const next = serializeDescriptionDocument(staged, { videoId });
    if (videoId) {
      const key = `tubelock_upload_${videoId}`;
      try {
        let draft;
        try { draft = JSON.parse(localStorage.getItem(key)); } catch { /* Replace unreadable draft metadata. */ }
        localStorage.setItem(key, JSON.stringify({ ...draft, description: next }));
      } catch {
        throw new Error('เก็บคำอธิบายในฉบับร่างของเบราว์เซอร์ไม่สำเร็จ กรุณาลองอีกครั้ง');
      }

      // Persist description & attached images directly to Neon DB immediately so edits
      // made on /upload (even after the video is QUEUED / PROCESSING / READY) appear on /watch right away.
      const patchRes = await fetch(`/api/videos/${videoId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: next }),
      }).catch(() => null);
      if (!patchRes || !patchRes.ok) {
        const patchErr = await patchRes?.json().catch(() => null);
        if (['QUEUED', 'PROCESSING', 'TRANSCODING', 'READY'].includes(currentStatus)) {
          throw new Error(patchErr?.error || 'บันทึกคำอธิบายลงฐานข้อมูลไม่สำเร็จ กรุณาลองกดเสร็จสิ้นอีกครั้ง');
        }
      } else {
        addLog('💾 บันทึกคำอธิบายและภาพแนบลงฐานข้อมูลแล้ว (อัปเดตหน้า Watch ทันที)');
      }
    }
    descriptionRef.current = next;
    setDescription(next);
  }

  // Dispatch lightweight GitHub Action to extract 3 segment thumbnails (15% / 50% / 85%)
  const handleDispatchThumbnails = useCallback(
    async (overrideVideoId, overrideRawName, { quietIfNotDeployed = false } = {}) => {
      const vidId = overrideVideoId || activeVideoIdRef.current;
      if (!vidId || isDispatchingThumbsRef.current) return;

      isDispatchingThumbsRef.current = true;
      setThumbnailStatus('generating');
      try {
        const res = await fetch('/api/upload/dispatch-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: vidId,
            workflowType: 'thumbnails',
            rawFileName: overrideRawName || '',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          if (quietIfNotDeployed && data.workflowNotFound) {
            setThumbnailStatus('waiting');
            return;
          }
          throw new Error(data.error || 'ไม่สามารถสั่งดึงภาพปก 3 ช่วงได้');
        }
        addLog('🖼️ ส่งคำสั่ง GitHub Actions สกัดภาพปก 3 ช่วงของวิดีโอแล้ว');
        startPollingStatus(vidId);
      } catch (err) {
        setThumbnailStatus('failed');
        addLog(`⚠️ สกัดภาพปก 3 ช่วงอัตโนมัติไม่สำเร็จ: ${err.message}`);
      } finally {
        isDispatchingThumbsRef.current = false;
      }
    },
    [addLog, startPollingStatus]
  );

  const handleSelectThumbnail = async (nextUrl, sourceLabel = '') => {
    const vidId = activeVideoIdRef.current || activeVideoId;
    thumbnailRef.current = nextUrl;
    setThumbnailUrl(nextUrl);
    if (sourceLabel) {
      addLog(`🖼️ เลือกภาพปกวิดีโอ (${sourceLabel === 'custom' ? 'อัปโหลดไฟล์เอง' : sourceLabel}) เรียบร้อย`);
    }
    if (!vidId) return;
    setIsSavingThumbnail(true);
    try {
      await persistVideoPatch(vidId, { thumbnailUrl: nextUrl });
    } finally {
      setIsSavingThumbnail(false);
    }
  };

  useEffect(() => {
    const uploadId = new URLSearchParams(window.location.search).get('upload_id');
    if (!uploadId) {
      setIsRestoring(false);
      return;
    }

    const id = decodeUploadId(uploadId);
    if (!id) {
      setErrorMsg('รหัสงานอัปโหลดไม่ถูกต้อง');
      setIsRestoring(false);
      return;
    }

    const controller = new AbortController();
    async function restore() {
      try {
        const response = await fetch(`/api/videos/${id}/status?restore=1`, { signal: controller.signal });
        const { video: job, error } = await response.json();
        if (!response.ok || !job) throw new Error(error || 'ไม่พบงานอัปโหลด');
        if (controller.signal.aborted) return;
        const canonicalId = encodeUploadId(id);
        if (canonicalId !== uploadId) {
          const url = new URL(window.location.href);
          url.searchParams.set('upload_id', canonicalId);
          window.history.replaceState(null, '', url);
        }

        activeVideoIdRef.current = id;
        setActiveVideoId(id);
        setRawFileName(job.rawFileName);
        setCurrentStatus(job.status);
        setTranscodeProgress(job.transcodeProgress);
        setStageDetail(job.stageDetail);
        const uploaded = job.rawUploaded ?? ['QUEUED', 'PROCESSING', 'TRANSCODING', 'READY'].includes(job.status);
        const totalBytes = Number(job.fileSizeBytes);
        setIsRawUploaded(uploaded);
        setUploadStats(prev => ({
          ...prev, percent: uploaded ? 100 : 0, uploadedBytes: uploaded ? totalBytes : 0, totalBytes,
        }));
        let draft;
        try { draft = JSON.parse(localStorage.getItem(`tubelock_upload_${id}`)); } catch {}
        setTitle(titleRef.current = draft?.title ?? job.title);
        const restoredDescription = draft?.description ?? job.description;
        setDescription(descriptionRef.current = restoredDescription);
        const isDefaultPlaceholderDesc =
          !job.description || job.description === 'สตรีมมิ่งผ่าน HLS Multi-bitrate (Serverless HLS Engine)';
        if (draft?.description && isDefaultPlaceholderDesc && draft.description !== job.description) {
          void persistVideoPatch(id, { description: draft.description });
        }
        setSourceLanguage(sourceLanguageRef.current = normalizeVideoLanguageCode(draft?.sourceLanguage ?? job.sourceLanguage ?? ''));
        setCategory(categoryRef.current = draft?.category ?? job.category);
        setTags(tagsRef.current = draft?.tags ?? job.tags);
        const restoredPlaylistIds = Array.isArray(draft?.selectedPlaylistIds)
          ? draft.selectedPlaylistIds.filter((id) => Number.isInteger(id) && id > 0)
          : [];
        selectedPlaylistIdsRef.current = restoredPlaylistIds;
        setSelectedPlaylistIds(restoredPlaylistIds);
        setContentRating(draft?.contentRating ?? job.userSelectedRating ?? job.contentRating);
        setVisibility(draft?.visibility ?? job.visibility ?? 'public');
        setActiveStep(job.status === 'UPLOADING' ? draft?.activeStep ?? 1 : 4);
        setSubtitleMode(draft?.subtitleMode === 'requested-ai' || draft?.subtitleMode === 'manual' ? draft.subtitleMode : 'auto');
        setManualSubtitleFile(draft?.manualSubtitleFile ?? null);
        setCustomPrompt(draft?.customPrompt ?? '');
        const restoredThumbOptions =
          Array.isArray(job.thumbnailOptions) && job.thumbnailOptions.length > 0
            ? job.thumbnailOptions
            : Array.isArray(draft?.thumbnailOptions)
              ? draft.thumbnailOptions
              : [];
        const restoredThumbUrl =
          job.thumbnailUrl ||
          draft?.thumbnailUrl ||
          restoredThumbOptions[1]?.dataUrl ||
          restoredThumbOptions[0]?.dataUrl ||
          '';
        thumbnailRef.current = restoredThumbUrl;
        thumbnailOptionsRef.current = restoredThumbOptions;
        setThumbnailUrl(restoredThumbUrl);
        setThumbnailOptions(restoredThumbOptions);
        setThumbnailStatus(job.thumbnailStatus || (restoredThumbOptions.length > 0 ? 'ready' : 'waiting'));
        if (!job.thumbnailUrl && (restoredThumbUrl || restoredThumbOptions.length > 0)) {
          void persistVideoPatch(id, {
            thumbnailUrl: restoredThumbUrl || undefined,
            thumbnailOptions: restoredThumbOptions.length > 0 ? restoredThumbOptions : undefined,
          });
        }
        if (
          uploaded &&
          job.status !== 'READY' &&
          restoredThumbOptions.length === 0 &&
          (job.thumbnailStatus || 'waiting') === 'waiting' &&
          !hasAutoDispatchedThumbsRef.current
        ) {
          hasAutoDispatchedThumbsRef.current = true;
          void handleDispatchThumbnails(id, job.rawFileName, { quietIfNotDeployed: true });
        }
        setAudioStatus(job.audioStatus);
        setSubtitleStatus(job.subtitleStatus);
        setSubtitleMeta(job.subtitleMeta || null);
        setGeneratedSubtitleSrt(job.subtitleSrt);
        setSubtitleTracks(Array.isArray(job.subtitleTracks) ? job.subtitleTracks : []);
        setSpriteSheetStatus(job.spriteStatus);
        setSpritePreviewUrl(job.spritePreviewUrl);
        setRatingCheckStatus(job.ratingCheckStatus);
        setVisionResult(job.visionAnalysis);
        setRunnerSpecs(job.runnerSpecs);
        if (Array.isArray(job.workerLogs)) syncWorkerLogs(job.workerLogs);
        if (job.status === 'READY') setCompletedVideo(job);
        setFileDetails(prev => ({
          ...prev,
          name: job.rawFileName || job.title,
          sizeBytes: Number(job.fileSizeBytes),
          sizeFormatted: `${(Number(job.fileSizeBytes) / 1048576).toFixed(1)} MB`,
          durationSec: job.duration,
          durationFormatted: formatDuration(job.duration),
          resolution: job.resolution,
          fps: job.fps,
          codec: job.codec,
        }));
        setErrorMsg(job.errorMessage || (job.status === 'UPLOADING' && !job.rawUploaded
          ? 'ไฟล์ต้นทางยังอัปโหลดไม่ครบ เปิดงานในแท็บเดิมเพื่ออัปโหลดต่อ หรือเริ่มอัปโหลดใหม่'
          : null));
        startPollingStatus(id);
      } catch (error) {
        if (!controller.signal.aborted) setErrorMsg(error.message);
      } finally {
        if (!controller.signal.aborted) setIsRestoring(false);
      }
    }
    void restore();
    return () => controller.abort();
  }, [startPollingStatus, persistVideoPatch, handleDispatchThumbnails, syncWorkerLogs]);

  useEffect(() => {
    if (!activeVideoId || isRestoring) return;
    try {
      localStorage.setItem(`tubelock_upload_${activeVideoId}`, JSON.stringify({
        title, description, sourceLanguage, category, tags, selectedPlaylistIds, contentRating, visibility, activeStep,
        subtitleMode, manualSubtitleFile, customPrompt,
        thumbnailUrl, thumbnailOptions,
      }));
    } catch {}
  }, [activeVideoId, isRestoring, title, description, sourceLanguage, category, tags, selectedPlaylistIds, contentRating, visibility, activeStep,
    subtitleMode, manualSubtitleFile, customPrompt, thumbnailUrl, thumbnailOptions]);

  // Immediate Upload to OneDrive as soon as a video file is selected
  const startImmediateOneDriveUpload = async (selectedFile, initialTitle, initialDesc) => {
    if (!selectedFile) return;

    uploadAbortedRef.current = false;
    setIsUploading(true);
    setIsRawUploaded(false);
    setErrorMsg(null);
    setUploadStats({
      percent: 0,
      percentExact: 0,
      uploadedBytes: 0,
      remainingBytes: selectedFile.size || 0,
      totalBytes: selectedFile.size || 0,
      speedMBs: '0.0',
      speedMbps: 0,
      avgSpeedMBs: '0.0',
      elapsedSeconds: 0,
      etaSeconds: 0,
      currentChunk: 0,
      completedChunks: 0,
      totalChunks: 1,
      parallelLanes: 1,
      activeLanes: 0,
      chunkSizeMB,
      lanes: [],
    });

    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
        (navigator.maxTouchPoints && navigator.maxTouchPoints > 1));

    const requestedParallelLanes = isMobileDevice ? Math.min(parallelLanes, 2) : parallelLanes;
    const activeChunkSizeMB =
      isMobileDevice || selectedFile.size < 200 * 1024 * 1024 ? Math.min(chunkSizeMB, 10) : chunkSizeMB;

    const resolvedFileName =
      selectedFile.name ||
      (selectedFile.lastModified ? `video_${selectedFile.lastModified}.mp4` : 'video_upload.mp4');

    setStageDetail('กำลังสร้าง Upload Session กับ OneDrive อัตโนมัติ...');
    addLog(
      `⚡ เริ่มอัปโหลดวิดีโอขึ้น OneDrive (${requestedParallelLanes > 1 ? `โหมดขนานสูงสุด ${requestedParallelLanes} เส้น` : '1 เส้นเดี่ยว'} • ก้อนละ ${activeChunkSizeMB} MB): "${resolvedFileName}"`
    );

    try {
      const sessionRes = await fetch('/api/upload/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: resolvedFileName,
          title: initialTitle,
          description: initialDesc,
          fileSize: selectedFile.size || 0,
          parallelParts: requestedParallelLanes,
        }),
      });

      if (!sessionRes.ok) {
        const errJson = await sessionRes.json().catch(() => ({}));
        const err = new Error(`[OneDrive Session Error] ${errJson.error || errJson.details || sessionRes.statusText}`);
        err.status = sessionRes.status;
        throw err;
      }

      const sessionData = await sessionRes.json();
      const { uploadUrl, videoId, rawFileName: serverRawName, parts, isMultipart } = sessionData;
      const uploadParts =
        Array.isArray(parts) && parts.length > 0
          ? parts
          : [{ index: 0, name: serverRawName, startByte: 0, endByte: selectedFile.size - 1, size: selectedFile.size, uploadUrl }];

      if (uploadAbortedRef.current) return;

      activeUploadUrlsRef.current = uploadParts.map((p) => p.uploadUrl).filter(Boolean);
      activeVideoIdRef.current = videoId;
      setActiveVideoId(videoId);
      window.history.replaceState(null, '', `/upload?upload_id=${encodeUploadId(videoId)}`);
      setRawFileName(serverRawName);
      addLog(
        isMultipart
          ? `🚀 ได้รับ OneDrive Parallel Session ${uploadParts.length} เส้นขนาน (Video ID: #${videoId}) กำลังส่งไฟล์เข้า /raw/${serverRawName}/...`
          : `ได้รับ OneDrive Session (Video ID: #${videoId}) กำลังส่งไฟล์เข้า /raw/${serverRawName}...`
      );

      // Persist client-captured thumbnails immediately if already extracted
      if (thumbnailRef.current || thumbnailOptionsRef.current.length > 0) {
        void persistVideoPatch(videoId, {
          thumbnailUrl: thumbnailRef.current || undefined,
          thumbnailOptions: thumbnailOptionsRef.current.length > 0 ? thumbnailOptionsRef.current : undefined,
        });
      }

      const totalSize = selectedFile.size;
      let finalStats = null;

      await uploadFileParallelToOneDrive(selectedFile, uploadParts, {
        chunkSizeMB: activeChunkSizeMB,
        activeXhrsRef,
        isAborted: () => uploadAbortedRef.current,
        onLog: addLog,
        onProgress: (stats) => {
          finalStats = stats;
          setUploadStats(stats);
          setStageDetail(
            `กำลังอัปโหลดขึ้น OneDrive: ${stats.percentExact.toFixed(1)}% (${formatDetailedBytes(stats.uploadedBytes)} / ${formatDetailedBytes(stats.totalBytes)} • ${stats.speedMBs} MB/s${stats.etaSeconds > 0 ? ` • เหลือ ${formatThaiDurationClock(stats.etaSeconds)}` : ''})`
          );
        },
      });

      activeXhrsRef.current.clear();
      if (uploadAbortedRef.current) return;

      setIsUploading(false);
      setIsRawUploaded(true);
      setUploadStats((prev) => ({
        ...prev,
        ...(finalStats || {}),
        percent: 100,
        percentExact: 100,
        uploadedBytes: totalSize,
        remainingBytes: 0,
        etaSeconds: 0,
      }));
      setStageDetail('อัปโหลดวิดีโอขึ้น OneDrive ครบ 100% พร้อมให้ GitHub Actions ดึงข้อมูลได้ทันที');
      addLog(
        `✅ อัปโหลดวิดีโอขึ้น OneDrive (/raw/${serverRawName}) สำเร็จ 100%${
          finalStats
            ? ` ใน ${formatThaiDurationClock(finalStats.elapsedSeconds)} (เฉลี่ย ${finalStats.avgSpeedMBs} MB/s • ${uploadParts.length} เส้น)`
            : ''
        }! พร้อมรัน GitHub Actions`
      );
      void loadAccountQuota();

      // Immediately dispatch 3-segment thumbnail extractor in the background
      void handleDispatchThumbnails(videoId, serverRawName, { quietIfNotDeployed: true });

      startPollingStatus(videoId);
    } catch (err) {
      activeXhrsRef.current.clear();
      setIsUploading(false);
      if (err.message === 'UPLOAD_CANCELLED_BY_USER' || uploadAbortedRef.current) {
        addLog(`🛑 ยกเลิกการอัปโหลดขึ้น OneDrive ตามคำสั่งผู้ใช้เรียบร้อย`);
        return;
      }
      if (err?.status === 413 || err?.status === 400 || err?.status === 429) {
        console.warn('[Immediate OneDrive Upload Rejected]:', err.message);
      } else {
        console.error('[Immediate OneDrive Upload Error]:', err);
      }
      setErrorMsg(err.message);
      addLog(`❌ อัปโหลดขึ้น OneDrive ล้มเหลว: ${err.message}`);
    }
  };

  // Cancel Upload to OneDrive & Clean up OneDrive /raw/ file + Neon DB row
  const handleCancelUpload = async () => {
    setIsCancelling(true);
    uploadAbortedRef.current = true;
    if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);

    addLog(`🛑 กำลังยกเลิกการอัปโหลดและลบไฟล์วิดีโอออกจาก OneDrive...`);

    // 1. Abort all active XHR parallel chunk uploads if running
    if (activeXhrsRef.current && activeXhrsRef.current.size > 0) {
      for (const xhr of Array.from(activeXhrsRef.current)) {
        try {
          xhr.abort();
        } catch (_) { }
      }
      activeXhrsRef.current.clear();
    }

    // 2. Cancel all Microsoft Graph Upload Session URLs if present
    if (activeUploadUrlsRef.current.length > 0) {
      const urls = [...activeUploadUrlsRef.current];
      activeUploadUrlsRef.current = [];
      await Promise.all(
        urls.map((u) => fetch(u, { method: 'DELETE' }).catch(() => {}))
      );
    }

    // 3. Delete /raw/ file on OneDrive & DB record via DELETE /api/videos/[id]
    const targetVideoId = activeVideoIdRef.current || activeVideoId;
    if (targetVideoId) {
      try {
        await fetch(`/api/videos/${targetVideoId}`, { method: 'DELETE' });
        addLog(`🗑️ ลบไฟล์ต้นฉบับบน OneDrive และข้อมูลวิดีโอ #${targetVideoId} ออกจากระบบเรียบร้อย`);
      } catch (delErr) {
        console.warn('[Cancel Delete Error]:', delErr.message);
      }
    }

    // 4. Reset all states back to file selection dropzone
    try { localStorage.removeItem(`tubelock_upload_${targetVideoId}`); } catch {}
    window.history.replaceState(null, '', '/upload');
    activeVideoIdRef.current = null;
    fileRef.current = null;
    titleRef.current = '';
    descriptionRef.current = '';
    sourceLanguageRef.current = '';
    setFile(null);
    setTitle('');
    setDescription('');
    setSourceLanguage('');
    setCategory('general');
    setTags(['HLS', 'stream']);
    selectedPlaylistIdsRef.current = [];
    setSelectedPlaylistIds([]);
    setThumbnailUrl('');
    setIsUploading(false);
    setIsRawUploaded(false);
    setIsCancelling(false);
    setActiveVideoId(null);
    setRawFileName('');
    setCurrentStatus(null);
    setTranscodeProgress(0);
    setStageDetail('');
    setErrorMsg(null);
    setCompletedVideo(null);
    setRunnerSpecs(null);
    runnerSpecsLoggedRef.current = false;
    setActiveStep(1);
    setManualSubtitleFile(null);
    setSubtitleStatus('waiting');
    setSubtitleMeta(null);
    setIsDispatchingSubtitles(false);
    setGeneratedSubtitleSrt('');
    setContentRating('all');
    setVisibility('public');
    setSpritePreviewUrl('');
    setRatingCheckStatus('pending');
    setVisionResult(null);
    setAudioStatus('waiting');
    setSpriteSheetStatus('waiting');
    setLogs([]);
    if (fileInputRef.current) fileInputRef.current.value = '';
    void loadAccountQuota();
  };

  // Handle File Selection
  const handleFile = async (selectedFile) => {
    if (!selectedFile) return;

    // Pre-flight check against per-file limit and per-account quota before entering wizard
    const sizeFormatted = formatBytes(selectedFile.size);
    if (accountQuota?.maxUploadBytes && selectedFile.size > accountQuota.maxUploadBytes) {
      setErrorMsg(
        `ไฟล์ "${selectedFile.name}" (${sizeFormatted}) มีขนาดเกินขีดจำกัดการอัปโหลดสูงสุด ${accountQuota.maxUploadGB} GB ต่อไฟล์`
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (
      !accountQuota?.unlimited &&
      typeof accountQuota?.remainingBytes === 'number' &&
      selectedFile.size > accountQuota.remainingBytes
    ) {
      setErrorMsg(
        `พื้นที่โควตาบัญชีไม่เพียงพอสำหรับไฟล์ "${selectedFile.name}" (${sizeFormatted}) — เหลือพื้นที่ ${accountQuota.remainingGB.toFixed(2)} GB จากโควตา ${accountQuota.quotaGB} GB`
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    selectedPlaylistIdsRef.current = [];
    setSelectedPlaylistIds([]);
    setErrorMsg(null);
    setCompletedVideo(null);
    setCurrentStatus(null);
    setTranscodeProgress(0);

    const cleanBaseName = selectedFile.name.replace(/\.[^/.]+$/, '').trim();
    setTitle(cleanBaseName);
    titleRef.current = cleanBaseName;
    const defaultDesc = `สตรีมมิ่งผ่าน HLS Multi-bitrate (Serverless HLS Engine)`;
    setDescription(defaultDesc);
    descriptionRef.current = defaultDesc;

    const lastModifiedDate = selectedFile.lastModified
      ? new Date(selectedFile.lastModified).toLocaleDateString('th-TH', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
      : '-';

    addLog(`เลือกไฟล์: "${selectedFile.name}" (${sizeFormatted})`);

    const detectedMime =
      selectedFile.type ||
      (selectedFile.name.toLowerCase().endsWith('.mov')
        ? 'video/quicktime'
        : selectedFile.name.toLowerCase().endsWith('.mkv')
          ? 'video/x-matroska'
          : 'video/mp4');

    setFileDetails({
      name: selectedFile.name,
      sizeFormatted,
      sizeBytes: selectedFile.size,
      width: 0,
      height: 0,
      resolution: 'Original / Auto',
      aspectRatio: 'Auto',
      durationSec: 0,
      durationFormatted: '0:00',
      approxBitrate: 'คำนวณตอน Transcode',
      fps: 30,
      codec: 'Source / H.264',
      mimeType: detectedMime,
      lastModified: lastModifiedDate,
    });

    const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

    let activeFile = selectedFile;
    if (isAndroid && selectedFile.size <= 250 * 1024 * 1024) {
      try {
        addLog(`กำลังอ่านไฟล์เข้า Memory Cache เพื่อป้องกัน Android SAF Revoke (${sizeFormatted})...`);
        const buffer = await selectedFile.arrayBuffer();
        activeFile = new File([buffer], selectedFile.name, {
          type: detectedMime,
          lastModified: selectedFile.lastModified || Date.now(),
        });
        addLog(`โหลดไฟล์เข้าหน่วยความจำสำเร็จ ปลดล็อกสิทธิ์ Android เรียบร้อย`);
      } catch (readErr) {
        console.error('In-memory clone error:', readErr);
        addLog(`คำเตือน: โคลนเข้าหน่วยความจำไม่สำเร็จ (${readErr.message}) จะใช้สตรีมไฟล์โดยตรง`);
      }
    }

    fileRef.current = activeFile;
    setFile(activeFile);

    // Start immediate OneDrive upload in the background right away!
    startImmediateOneDriveUpload(activeFile, cleanBaseName, defaultDesc);

    try {
      const headerCodec = await detectCodecFromHeader(selectedFile);
      const meta = await extractVideoMetadata(selectedFile);
      const dur = Math.round(meta.duration || 0);
      const w = meta.width || 0;
      const h = meta.height || 0;
      const activeCodec = headerCodec ? headerCodec.toUpperCase() : 'H.264';
      const resLabel =
        w && h
          ? detectResolutionLabel(w, h, { fileSize: selectedFile.size, codec: headerCodec })
          : headerCodec
            ? detectResolutionLabel(0, 0, { fileSize: selectedFile.size, codec: headerCodec })
            : 'Original / Auto';
      const aspectLabel = w && h ? formatAspectRatio(w, h) : 'Auto';
      const bitrateNum = dur > 0 ? ((selectedFile.size * 8) / dur / 1000000).toFixed(2) : '0';

      setFileDetails({
        name: selectedFile.name,
        sizeFormatted,
        sizeBytes: selectedFile.size,
        width: w,
        height: h,
        resolution: w && h ? `${w} x ${h} (${resLabel})` : resLabel,
        aspectRatio: aspectLabel,
        durationSec: dur,
        durationFormatted: formatDuration(dur),
        approxBitrate: dur > 0 ? `${bitrateNum} Mbps` : 'คำนวณตอน Transcode',
        fps: meta.fps || 30,
        codec: `${activeCodec} / Source`,
        mimeType: detectedMime,
        lastModified: lastModifiedDate,
      });

      if (Array.isArray(meta.thumbnailOptions) && meta.thumbnailOptions.length > 0) {
        setThumbnailOptions(meta.thumbnailOptions);
        thumbnailOptionsRef.current = meta.thumbnailOptions;
      }

      if (meta.thumbnailDataUrl && !thumbnailRef.current) {
        setThumbnailUrl(meta.thumbnailDataUrl);
        thumbnailRef.current = meta.thumbnailDataUrl;
      }

      const activeVid = activeVideoIdRef.current;
      if (activeVid && (meta.thumbnailDataUrl || meta.thumbnailOptions?.length > 0)) {
        void persistVideoPatch(activeVid, {
          thumbnailUrl: thumbnailRef.current || meta.thumbnailDataUrl || undefined,
          thumbnailOptions: meta.thumbnailOptions?.length > 0 ? meta.thumbnailOptions : undefined,
        });
      }

      if (w && h && (h > w || aspectLabel.includes('9:16'))) {
        setCategory('shorts');
        categoryRef.current = 'shorts';
        setTags((prev) => (prev.includes('Shorts') ? prev : ['Shorts', ...prev]));
      }

      if (w && h) {
        addLog(`วิเคราะห์ข้อมูลวิดีโอ: ${w}x${h} [${resLabel}], สัดส่วน: ${aspectLabel}, ความยาว ${formatDuration(dur)}`);
      }
    } catch {
      addLog(`เข้าสู่โหมดอัปโหลด (ข้อมูลสเปกวิดีโอแบบละเอียดจะถูกดึงตอน Transcode)`);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) handleFile(dropped);
  };

  // Dispatch Workflow #1: Audio Extraction & AI Subtitles (supports resuming from checkpoint or starting fresh)
  const handleDispatchSubtitles = async ({ resumeMode = 'resume' } = {}) => {
    const vidId = activeVideoIdRef.current || activeVideoId;
    if (!vidId || isDispatchingSubtitles) return;
    if (subtitleStatus === 'extracting' || subtitleStatus === 'processing' || audioStatus === 'extracting') return;

    setIsDispatchingSubtitles(true);
    setSubtitleStatus('extracting');
    setAudioStatus((prev) => (prev === 'ready' ? 'ready' : 'extracting'));
    if (resumeMode === 'fresh') {
      setSubtitleMeta(null);
    } else {
      setSubtitleMeta((prev) => (prev ? { ...prev, state: 'running', issue: null } : prev));
    }
    addLog(
      resumeMode === 'fresh'
        ? '🚀 ส่งคำสั่งสร้างซับไตเติลใหม่ตั้งแต่ต้น (ล้าง Checkpoint) ไปยัง GitHub Actions...'
        : '🚀 ส่งคำสั่งสร้าง/ทำซับไตเติลต่อจาก Checkpoint ไปยัง GitHub Actions...'
    );

    try {
      const res = await fetch('/api/upload/dispatch-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: vidId,
          workflowType: 'audio_subtitles',
          rawFileName,
          sourceLanguage: sourceLanguageRef.current || sourceLanguage || '',
          customPrompt,
          resumeMode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'ไม่สามารถส่งคำสั่งสร้างซับไตเติลได้');
      }
      addLog(`✅ ${data.message || 'ส่งคำสั่งสร้างซับไตเติลสำเร็จ'}`);
      startPollingStatus(vidId);
    } catch (err) {
      setSubtitleStatus('failed');
      addLog(`❌ สั่งสร้างซับไตเติลไม่สำเร็จ: ${err.message}`);
    } finally {
      setIsDispatchingSubtitles(false);
    }
  };

  // Dispatch Workflow #2: Detailed Sprite Sheet Grid & Content Rating AI Verification
  const handleDispatchSpriteRating = async ({ userRating = contentRating, autoApply = false } = {}) => {
    const vidId = activeVideoIdRef.current || activeVideoId;
    if (!vidId || !isRawUploaded || isDispatchingSpriteRef.current) return;
    if (spriteSheetStatus === 'generating' || ratingCheckStatus === 'analyzing') return;

    isDispatchingSpriteRef.current = true;
    setSpriteSheetStatus('generating');
    setRatingCheckStatus('analyzing');
    addLog(`🚀 สั่งรัน GitHub Action #2 (sprite-content-rating.yml) สร้าง Sprite Sheet Grid 25 เฟรม & ตรวจเรตเนื้อหา...`);

    try {
      const res = await fetch('/api/upload/dispatch-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: vidId,
          workflowType: 'sprite_rating',
          rawFileName,
          userRating,
          autoApply,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'ไม่สามารถส่งคำสั่งรัน GitHub Action #2 ได้');
      }
      if (data.alreadyRunning) {
        addLog(`ℹ️ GitHub Action #2 กำลังสร้าง Sprite Grid หรือตรวจเรตเนื้อหาอยู่แล้ว`);
      } else {
        addLog(`✅ ส่งคำสั่ง GitHub Action #2 สำเร็จ: กำลังสร้าง Sprite Sheet Grid และส่งให้ Gemini Vision ประเมินเรตเนื้อหา`);
      }
      startPollingStatus(vidId);
    } catch (err) {
      setSpriteSheetStatus('failed');
      addLog(`❌ สั่งรัน GitHub Action #2 ล้มเหลว: ${err.message}`);
    } finally {
      isDispatchingSpriteRef.current = false;
    }
  };

  // Start Pipeline (Step 4 Deploy): Trigger HLS Transcode (#3) + AI Subtitles (#1) + Sprite Rating (#2)
  const handleStartPipeline = async () => {
    const vidId = activeVideoIdRef.current || activeVideoId;
    if (!vidId || !isRawUploaded || isUploading) {
      addLog(`⚠️ กรุณารอให้อัปโหลดวิดีโอขึ้น OneDrive เสร็จครบ 100% ก่อนทำการกดยืนยันเผยแพร่`);
      return;
    }
    if (
      isStartingPipelineRef.current ||
      isStartingPipeline ||
      currentStatus === 'PROCESSING' ||
      currentStatus === 'TRANSCODING' ||
      currentStatus === 'QUEUED' ||
      currentStatus === 'READY'
    ) {
      addLog(`⚠️ วิดีโอนี้อยู่ในคิวหรือกำลังประมวลผลอยู่แล้ว ไม่สามารถส่งซ้ำได้`);
      return;
    }

    const finalSourceLanguage = normalizeVideoLanguageCode(sourceLanguageRef.current || sourceLanguage || '');
    if (!finalSourceLanguage) {
      const langErr = 'กรุณาเลือกภาษาเสียงพูดหลักของวิดีโอก่อนเผยแพร่';
      setErrorMsg(langErr);
      addLog(`⚠️ ${langErr}`);
      return;
    }

    const prevStatus = currentStatus;
    const prevStageDetail = stageDetail;

    isStartingPipelineRef.current = true;
    setIsStartingPipeline(true);
    setErrorMsg(null);
    setCurrentStatus('QUEUED');
    setStageDetail('กำลังส่งคำสั่งรัน GitHub Actions (HLS Multi-bitrate + AI Subtitles + Sprite Rating)...');
    setLatestWorkerBySource((prev) => ({
      ...prev,
      hls: { message: '🚀 กำลังส่งคำสั่งรัน GitHub Actions (transcode.yml)...' },
    }));
    addLog(`เรียก POST /api/upload/complete เพื่อสั่งรัน GitHub Actions...`);

    try {
      const finalTitle = (titleRef.current || title || '').trim() || fileDetails.name.replace(/\.[^/.]+$/, '').trim();
      const finalDesc = (descriptionRef.current || description || '').trim();
      const finalCategory = categoryRef.current || category || 'general';
      const finalTags = tagsRef.current || tags || [];

      const safeDurationSec = Math.max(0, Math.floor(Number(fileDetails.durationSec) || 0));
      const safeFpsVal = Number.isFinite(Number(fileDetails.fps)) && Number(fileDetails.fps) > 0
        ? Math.round(Number(fileDetails.fps) * 1000) / 1000
        : 0;

      const completeRes = await fetch('/api/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: vidId,
          rawFileName,
          title: finalTitle,
          description: finalDesc,
          sourceLanguage: finalSourceLanguage,
          category: finalCategory,
          tags: finalTags,
          playlistIds: selectedPlaylistIdsRef.current,
          contentRating,
          visibility,
          subtitleMode,
          manualSubtitleSrt:
            subtitleMode === 'manual' && manualSubtitleFile?.ext === 'srt'
              ? manualSubtitleFile.textContent
              : '',
          manualSubtitleVtt:
            subtitleMode === 'manual' && manualSubtitleFile?.ext === 'vtt'
              ? manualSubtitleFile.textContent
              : '',

          customPrompt,
          runAiRatingVerify: true,
          clientMeta: {
            duration: safeDurationSec,
            resolution: fileDetails.resolution || '',
            fps: safeFpsVal,
            codec: fileDetails.codec || '',
            thumbnailDataUrl: thumbnailUrl || '',
          },
        }),
      });

      const completeData = await completeRes.json();
      if (!completeRes.ok && !completeData.warning) {
        throw new Error(completeData.error || 'ส่งคำสั่งรัน GitHub Actions ไม่สำเร็จ');
      }

      if (completeData.warning) {
        addLog(`แจ้งเตือน: ${completeData.warning}`);
        setStageDetail(completeData.warning);
      } else if (completeData.alreadyRunning) {
        addLog(`ℹ️ ${completeData.message}`);
      } else {
        addLog(`✅ ส่งคำสั่งรัน GitHub Actions สำเร็จ (HLS Audio 192kbps Uniform + AI Workflows)`);
        setCurrentStatus('PROCESSING');
        if (completeData.dispatchedAudioSub) {
          setAudioStatus('extracting');
          setSubtitleStatus('processing');
        }
        if (completeData.dispatchedSpriteRating) {
          setSpriteSheetStatus((prev) => (prev === 'ready' ? 'ready' : 'generating'));
          setRatingCheckStatus('analyzing');
        }
      }

      startPollingStatus(vidId);
    } catch (err) {
      console.error('[Complete Pipeline Error]:', err);
      setCurrentStatus(prevStatus === 'QUEUED' || prevStatus === 'PROCESSING' || prevStatus === 'TRANSCODING' ? 'FAILED' : prevStatus);
      setStageDetail(prevStageDetail || '');
      setLatestWorkerBySource((prev) => ({
        ...prev,
        hls: { level: 'error', message: `❌ ${err.message}` },
      }));
      setErrorMsg(err.message);
      addLog(`❌ เกิดข้อผิดพลาด: ${err.message}`);
    } finally {
      isStartingPipelineRef.current = false;
      setIsStartingPipeline(false);
    }
  };

  // Fetch Queue Count
  const fetchQueueCount = useCallback(async () => {
    try {
      const res = await fetch('/api/videos/queue');
      if (res.ok) {
        const data = await res.json();
        setQueueCount(data.queue ? data.queue.length : 0);
      }
    } catch (_) { }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchQueueCount();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchQueueCount]);

  useEffect(() => {
    if (queueCount <= 0) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchQueueCount();
    }, 15000);
    return () => clearInterval(interval);
  }, [queueCount, fetchQueueCount]);

  const hasTitle = Boolean(title && title.trim().length > 0);
  const selectedSourceLang = getVideoLanguage(sourceLanguage);
  const hasSourceLanguage = Boolean(selectedSourceLang);
  const hasRating = Boolean(contentRating);

  // Honest Step Status Mapping for Stepper Badges
  const stepStatus = {
    1: {
      completed: hasTitle && hasSourceLanguage,
      statusText: !hasTitle
        ? 'รอระบุชื่อ'
        : !hasSourceLanguage
          ? 'รอเลือกภาษาเสียงพูด'
          : `ครบแล้ว (${selectedSourceLang.shortLabel})`,
    },
    2: {
      completed: Boolean(manualSubtitleFile || subtitleStatus === 'ready' || selectedSourceLang?.isNone),
      statusText:
        subtitleStatus === 'ready'
          ? 'สร้างซับแล้ว'
          : manualSubtitleFile
          ? 'แนบไฟล์แล้ว'
          : selectedSourceLang?.isNone
          ? 'ข้าม (ไม่มีเสียงพูด)'
          : !hasSourceLanguage
          ? 'รอเลือกภาษาตั้งต้น'
          : subtitleStatus === 'paused_quota'
          ? subtitleMeta?.totalChunks > 0
            ? `พักรอโควตา (${subtitleMeta.completedChunks || 0}/${subtitleMeta.totalChunks})`
            : 'พักรอโควตา'
          : subtitleStatus === 'failed'
          ? 'สร้างซับไม่สำเร็จ'
          : subtitleStatus === 'cancelled'
          ? 'ยกเลิกแล้ว'
          : subtitleStatus === 'extracting' || subtitleStatus === 'processing' || audioStatus === 'extracting'
          ? subtitleMeta?.totalChunks > 0
            ? `กำลังถอดเสียง (${subtitleMeta.completedChunks || 0}/${subtitleMeta.totalChunks})`
            : 'กำลังถอดเสียง...'
          : `พร้อมสร้างซับ (${selectedSourceLang.shortLabel})`,
    },
    3: {
      completed: Boolean(
        ratingCheckStatus === 'VERIFIED_MATCH' ||
          ratingCheckStatus === 'AI_AUTO_SELECTED' ||
          activeStep > 3
      ),
      statusText:
        ratingCheckStatus === 'AI_AUTO_SELECTED'
          ? 'AI จัดเรตแล้ว'
          : ratingCheckStatus === 'VERIFIED_MATCH'
          ? 'ตรวจสอบแล้ว'
          : ratingCheckStatus === 'analyzing' || spriteSheetStatus === 'generating'
          ? 'กำลังจัดเรต...'
          : contentRating === 'auto'
          ? 'ให้ AI จัดเรต'
          : 'เลือกเอง (ตรวจหลัง HLS)',
    },
    4: {
      completed: Boolean(completedVideo),
      statusText: completedVideo
        ? 'เผยแพร่แล้ว'
        : isStartingPipeline ||
          currentStatus === 'PROCESSING' ||
          currentStatus === 'TRANSCODING' ||
          currentStatus === 'QUEUED'
        ? 'กำลังดำเนินการ'
        : 'พร้อมตรวจสอบ',
    },
  };

  const isReadyToPublish =
    hasTitle &&
    hasSourceLanguage &&
    hasRating &&
    isRawUploaded &&
    !isUploading &&
    !isStartingPipeline &&
    currentStatus !== 'PROCESSING' &&
    currentStatus !== 'TRANSCODING' &&
    currentStatus !== 'QUEUED' &&
    currentStatus !== 'READY';

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0F0F0F] text-[#212529] dark:text-[#F1F1F1] pb-28 transition-colors duration-200">
      {/* Studio Sub-header */}
      <div className="border-b border-[#EFECE6] dark:border-white/10 bg-[#FBF9F5]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md sticky top-14 z-30 transition-colors duration-300">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/"
              className="px-3 py-1.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] border border-[#EFECE6] dark:border-white/10 transition inline-flex items-center gap-1.5 shrink-0"
              title="กลับหน้าหลัก"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">กลับหน้าหลัก</span>
            </Link>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-[15px] font-bold text-[#212529] dark:text-[#F1F1F1] truncate max-w-[180px] sm:max-w-[360px]">
                  {file || activeVideoId
                    ? title || fileDetails.name || 'กำลังเตรียมวิดีโอ'
                    : 'TubeLock Studio'}
                </h1>
                {(file || activeVideoId) && (
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${
                      completedVideo || currentStatus === 'READY'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                        : 'bg-[#FF7A00]/10 text-[#FF7A00]'
                    }`}
                  >
                    {completedVideo || currentStatus === 'READY'
                      ? 'เผยแพร่แล้ว'
                      : isRawUploaded
                      ? 'กำลังตั้งค่า'
                      : `อัปโหลด ${(uploadStats.percentExact ?? uploadStats.percent).toFixed(1)}%${
                          isUploading && Number(uploadStats.speedMBs) > 0
                            ? ` • ${uploadStats.speedMBs} MB/s${
                                uploadStats.etaSeconds > 0
                                  ? ` • เหลือ ${formatThaiDurationClock(uploadStats.etaSeconds)}`
                                  : ''
                              }`
                            : ''
                        }`}
                  </span>
                )}
              </div>
              {(activeVideoId || fileDetails.sizeFormatted !== '0 MB') && (
                <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] truncate">
                  {activeVideoId ? `ID: ${activeVideoId}` : ''}
                  {activeVideoId && fileDetails.sizeFormatted !== '0 MB' ? ' • ' : ''}
                  {fileDetails.sizeFormatted !== '0 MB' ? fileDetails.sizeFormatted : ''}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/upload/queue"
              className="text-xs px-3 py-1.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] text-[#212529] dark:text-[#F1F1F1] border border-[#EFECE6] dark:border-white/10 transition flex items-center gap-1.5 font-medium"
            >
              <ListOrdered className="w-3.5 h-3.5 text-[#8C857B]" />
              <span>คิวแปลงไฟล์</span>
              {queueCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-[#FF7A00] text-white text-[10px] font-mono">
                  {queueCount}
                </span>
              )}
            </Link>

            {/* Single Safe Overflow Menu for Destructive Cancel Action */}
            {(file || activeVideoId) && currentStatus !== 'READY' && (
              <div className="relative" ref={overflowMenuRef}>
                <button
                  type="button"
                  onClick={() => setShowOverflowMenu((prev) => !prev)}
                  className="p-2 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] text-[#212529] dark:text-[#F1F1F1] border border-[#EFECE6] dark:border-white/10 transition cursor-pointer"
                  aria-label="เมนูเพิ่มเติม"
                  aria-expanded={showOverflowMenu}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {showOverflowMenu && (
                  <div className="absolute right-0 top-full mt-1.5 w-52 bg-white dark:bg-[#1c1c1c] border border-[#EFECE6] dark:border-white/15 rounded-xl shadow-xl p-1.5 z-50">
                    <button
                      type="button"
                      disabled={isCancelling}
                      onClick={() => {
                        setShowOverflowMenu(false);
                        setShowCancelModal(true);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer disabled:opacity-50"
                    >
                      ยกเลิกและลบงานนี้...
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-5 sm:pt-6">
        {errorMsg && (!activeVideoId || activeStep !== 4) && (
          <div role="alert" className="mb-4 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs sm:text-sm text-rose-700 dark:text-rose-400">
            {errorMsg}
          </div>
        )}

        {/* State A: File Drop Zone (No file selected yet) */}
        {isRestoring ? (
          <div role="status" className="py-16 text-center text-sm text-[#8C857B] dark:text-[#9A9A9A] flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#FF7A00]" />
            <span>กำลังโหลดงานอัปโหลด...</span>
          </div>
        ) : !file && !activeVideoId ? (
          <div className="max-w-3xl mx-auto space-y-5 pt-2">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-10 sm:p-14 text-center cursor-pointer transition-all duration-200 bg-white dark:bg-[#181818] shadow-xs group ${
                isDragOver
                  ? 'border-[#FF7A00] bg-[#FF7A00]/5 scale-[1.01]'
                  : 'border-[#FF7A00]/35 hover:border-[#FF7A00]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*,.mp4,.mkv,.mov,.webm,.avi"
                className="hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
              />

              <div className="w-14 h-14 rounded-2xl bg-[#FF7A00] text-white flex items-center justify-center mx-auto mb-5 shadow-md shadow-[#FF7A00]/20">
                <Upload className="w-6 h-6" />
              </div>

              <h2 className="text-lg sm:text-xl font-bold text-[#212529] dark:text-[#F1F1F1] mb-2">
                ลากไฟล์วิดีโอมาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์
              </h2>
              <p className="text-xs sm:text-sm text-[#6C655D] dark:text-[#AAAAAA] max-w-md mx-auto mb-6 leading-relaxed">
                รองรับ MP4, MKV, MOV, WebM สูงสุดไฟล์ละ {accountQuota?.maxUploadGB ?? 64} GB • เมื่อเลือกไฟล์แล้วสามารถตั้งค่ารายละเอียด สั่ง AI ถอดเสียง และกำหนดเรตเนื้อหาได้ทันที
              </p>

              <button
                type="button"
                className="px-6 py-2.5 rounded-xl bg-[#FF7A00] hover:bg-[#E86E00] text-white text-xs sm:text-sm font-semibold transition pointer-events-none"
              >
                เลือกไฟล์วิดีโอจากเครื่อง
              </button>
            </div>

            {/* Per-Account Storage Quota Card */}
            <div className="p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-[#FF7A00]/12 text-[#FF7A00] flex items-center justify-center shrink-0">
                    <HardDrive className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-[#212529] dark:text-[#F1F1F1]">
                      โควตาพื้นที่จัดเก็บของบัญชีคุณ
                    </div>
                    <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A]">
                      {quotaLoading
                        ? 'กำลังตรวจสอบข้อมูลพื้นที่บัญชี...'
                        : accountQuota
                          ? accountQuota.unlimited || accountQuota.quotaGB == null
                            ? `ใช้ไป ${accountQuota.usedGB.toFixed(2)} GB (${accountQuota.videoCount} คลิป) • ไม่จำกัดต่อบัญชี`
                            : `ใช้ไป ${accountQuota.usedGB.toFixed(2)} GB จาก ${accountQuota.quotaGB} GB • คงเหลือ ${accountQuota.remainingGB.toFixed(2)} GB`
                          : 'ไม่จำกัดต่อบัญชี • อัปโหลดสูงสุด 64 GB ต่อไฟล์'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold">
                    {!accountQuota || accountQuota.unlimited || accountQuota.quotaGB == null
                      ? 'ไม่จำกัดต่อบัญชี'
                      : `โควตา ${accountQuota.quotaGB} GB`}
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-[#F5F2EB] dark:bg-white/10 text-[11px] font-mono font-semibold text-[#6C655D] dark:text-[#CCCCCC]">
                    สูงสุด {accountQuota?.maxUploadGB ?? 64} GB / ไฟล์
                  </span>
                  <Link
                    href="/settings?onedrive"
                    className="px-2.5 py-1 rounded-full bg-[#FF7A00]/10 hover:bg-[#FF7A00]/20 text-[#C55700] dark:text-[#FF963D] text-[11px] font-semibold transition"
                  >
                    จัดการพื้นที่
                  </Link>
                </div>
              </div>

              {accountQuota && !accountQuota.unlimited && accountQuota.quotaGB != null && (
                <div className="space-y-1.5">
                  <div className="w-full h-2 rounded-full bg-[#F4F0E8] dark:bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        (accountQuota.usedPercentage || 0) >= 95
                          ? 'bg-rose-500'
                          : (accountQuota.usedPercentage || 0) >= 80
                            ? 'bg-amber-500'
                            : 'bg-[#FF7A00]'
                      }`}
                      style={{
                        width: `${
                          accountQuota.usedPercentage > 0
                            ? Math.max(accountQuota.usedPercentage, 1.5)
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-[#8C857B] dark:text-[#9A9A9A] font-mono">
                    <span>
                      {accountQuota.videoCount} คลิปในโควตา ({accountQuota.usedPercentage.toFixed(1)}%)
                    </span>
                    <span
                      className={
                        accountQuota.remainingGB < 5
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      }
                    >
                      ว่าง {accountQuota.remainingGB.toFixed(2)} GB
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Pre-Upload Speed & Chunk Configuration */}
            <div className="p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl divide-y divide-[#F5F2EB] dark:divide-white/10 space-y-3.5">
              {/* Parallel Upload Streams */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs sm:text-sm font-semibold text-[#212529] dark:text-[#F1F1F1]">
                    เร่งความเร็วด้วยอัปโหลดขนาน (Parallel Streams)
                  </div>
                  <div className="text-xs text-[#8C857B] dark:text-[#9A9A9A] mt-0.5">
                    แบ่งไฟล์ใหญ่ยิงหลายท่อเข้า OneDrive พร้อมกัน — แนะนำ 4 เส้น (ไฟล์ต่ำกว่า 64 MB ใช้ 1 เส้นอัตโนมัติ)
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {[1, 2, 4, 6].map((lanesOpt) => (
                    <button
                      key={lanesOpt}
                      type="button"
                      onClick={() => handleSelectParallelLanes(lanesOpt)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-mono font-semibold border transition cursor-pointer ${
                        parallelLanes === lanesOpt
                          ? 'bg-[#FF7A00] text-white border-[#FF7A00]'
                          : 'bg-[#F4F0E8] dark:bg-[#222222] border-[#EFECE6] dark:border-white/10 text-[#6C655D] dark:text-[#AAAAAA] hover:text-[#212529] dark:hover:text-[#F1F1F1]'
                      }`}
                    >
                      {lanesOpt} เส้น
                    </button>
                  ))}
                </div>
              </div>

              {/* Chunk Size */}
              <div className="pt-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs sm:text-sm font-semibold text-[#212529] dark:text-[#F1F1F1]">
                    ขนาดก้อนอัปโหลดต่อรอบ (Chunk Size)
                  </div>
                  <div className="text-xs text-[#8C857B] dark:text-[#9A9A9A] mt-0.5">
                    ก้อนใหญ่ขึ้นช่วยลดรอบรอ Commit กับ OneDrive — แนะนำ 50 MB หรือ 59 MB สำหรับเน็ตเร็ว
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {[10, 20, 50, 59].map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => handleSelectChunkSize(sz)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-mono font-semibold border transition cursor-pointer ${
                        chunkSizeMB === sz
                          ? 'bg-[#FF7A00] text-white border-[#FF7A00]'
                          : 'bg-[#F4F0E8] dark:bg-[#222222] border-[#EFECE6] dark:border-white/10 text-[#6C655D] dark:text-[#AAAAAA] hover:text-[#212529] dark:hover:text-[#F1F1F1]'
                      }`}
                    >
                      {sz} MB
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Clean Feature Highlights */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
              <div className="p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl">
                <div className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1] mb-1">
                  1. ถอดเสียง &amp; สร้างซับ AI
                </div>
                <div className="text-xs text-[#6C655D] dark:text-[#9A9A9A] leading-relaxed">
                  สั่งถอดเสียงทำซับไตเติลอัตโนมัติ หรือแนบไฟล์ .SRT / .VTT เอง
                </div>
              </div>
              <div className="p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl">
                <div className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1] mb-1">
                  2. จัดเรต &amp; ตรวจหลังหั่น HLS
                </div>
                <div className="text-xs text-[#6C655D] dark:text-[#9A9A9A] leading-relaxed">
                  เลือกเรตเองให้ AI ตรวจหลังหั่น HLS เสร็จ หรือกดให้ AI จัดเรตให้ทันที
                </div>
              </div>
              <div className="p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl">
                <div className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1] mb-1">
                  3. สตรีม HLS เสียงสม่ำเสมอ
                </div>
                <div className="text-xs text-[#6C655D] dark:text-[#9A9A9A] leading-relaxed">
                  รองรับหลายความละเอียด พร้อมล็อกคุณภาพเสียงเท่ากันทุกระดับ
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* State B: Multi-Step Studio Workspace */
          <div className="space-y-5">
            {/* Top Interactive Stepper Bar */}
            <StepIndicator
              activeStep={activeStep}
              setActiveStep={setActiveStep}
              stepStatus={stepStatus}
            />

            {/* Main Grid: Preview/Cloud Status Left (lg:col-span-4) & Active Step Right (lg:col-span-8) */}
            <div className="grid grid-cols-12 gap-5 items-start">
              {/* Right Column on Desktop, First on Mobile: Active Step Form */}
              <div className="col-span-12 lg:col-span-8 order-1 lg:order-2 space-y-5">
                {activeStep === 1 && (
                  <StepDetails
                    title={title}
                    setTitle={(val) => {
                      setTitle(val);
                      titleRef.current = val;
                    }}
                    description={description}
                    onSaveDescription={saveDescription}
                    sourceLanguage={sourceLanguage}
                    setSourceLanguage={(val) => {
                      const next = normalizeVideoLanguageCode(val);
                      setSourceLanguage(next);
                      sourceLanguageRef.current = next;
                    }}
                    category={category}
                    setCategory={(val) => {
                      setCategory(val);
                      categoryRef.current = val;
                    }}
                    tags={tags}
                    setTags={(val) => {
                      setTags(val);
                      tagsRef.current = val;
                    }}
                    selectedPlaylistIds={selectedPlaylistIds}
                    onChangePlaylists={(ids) => {
                      selectedPlaylistIdsRef.current = ids;
                      setSelectedPlaylistIds(ids);
                    }}
                    thumbnailUrl={thumbnailUrl}
                    thumbnailOptions={thumbnailOptions}
                    thumbnailStatus={thumbnailStatus}
                    isRawUploaded={isRawUploaded}
                    isSavingThumbnail={isSavingThumbnail}
                    onSelectThumbnail={handleSelectThumbnail}
                    onDispatchThumbnails={() =>
                      handleDispatchThumbnails(activeVideoIdRef.current || activeVideoId, rawFileName)
                    }
                    visionResult={visionResult}
                    onAddLog={addLog}
                    workerDetail={latestWorkerBySource.thumbnail?.message || ''}
                  />
                )}

                {activeStep === 2 && (
                  <StepSubtitles
                    videoId={activeVideoId}
                    sourceLanguage={sourceLanguage}
                    setSourceLanguage={(val) => {
                      const next = normalizeVideoLanguageCode(val);
                      setSourceLanguage(next);
                      sourceLanguageRef.current = next;
                    }}
                    subtitleMode={subtitleMode}
                    setSubtitleMode={setSubtitleMode}
                    manualSubtitleFile={manualSubtitleFile}
                    setManualSubtitleFile={setManualSubtitleFile}
                    customPrompt={customPrompt}
                    setCustomPrompt={setCustomPrompt}
                    generatedSubtitleSrt={generatedSubtitleSrt}
                    subtitleTracks={subtitleTracks}
                    subtitleStatus={subtitleStatus}
                    audioStatus={audioStatus}
                    subtitleMeta={subtitleMeta}
                    workerDetail={latestWorkerBySource.subtitles?.message || ''}
                    isDispatchingSubtitles={isDispatchingSubtitles}
                    onDispatchSubtitles={activeVideoId ? handleDispatchSubtitles : null}
                    onAddLog={addLog}
                  />
                )}

                {activeStep === 3 && (
                  <StepRatingVision
                    contentRating={contentRating}
                    setContentRating={setContentRating}
                    isRawUploaded={isRawUploaded}
                    uploadPercent={uploadStats.percent}
                    spriteSheetStatus={spriteSheetStatus}
                    spritePreviewUrl={spritePreviewUrl}
                    ratingCheckStatus={ratingCheckStatus}
                    visionResult={visionResult}
                    onDispatchSpriteRating={handleDispatchSpriteRating}
                    onApplyRecommendation={(result) => {
                      setContentRating(result.suggestedRating);
                      addLog(`นำเรตติ้ง "${result.suggestedRatingLabel}" ไปใช้กับวิดีโอเรียบร้อย`);
                    }}
                    workerDetail={latestWorkerBySource.rating?.message || ''}
                  />
                )}

                {activeStep === 4 && (
                  <StepPublish
                    title={title}
                    sourceLanguage={sourceLanguage}
                    description={description}
                    category={category}
                    tags={tags}
                    contentRating={contentRating}
                    visibility={visibility}
                    setVisibility={setVisibility}
                    subtitleMode={subtitleMode}
                    manualSubtitleFile={manualSubtitleFile}
                    isUploading={isUploading}
                    isRawUploaded={isRawUploaded}
                    uploadPercent={uploadStats.percent}
                    currentStatus={currentStatus}
                    transcodeProgress={transcodeProgress}
                    completedVideo={completedVideo}
                    isStartingPipeline={isStartingPipeline}
                    errorMsg={errorMsg}
                    ratingCheckStatus={ratingCheckStatus}
                    stageDetail={stageDetail}
                    workerDetail={latestWorkerBySource.hls?.message || ''}
                  />
                )}

                {/* Unified Bottom Step Navigation Bar (No redundant cancel, single Primary CTA) */}
                <div className="flex items-center justify-between p-4 bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl shadow-xs gap-3">
                  <button
                    type="button"
                    disabled={activeStep <= 1}
                    onClick={() => setActiveStep((prev) => Math.max(1, prev - 1))}
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] text-[#212529] dark:text-[#F1F1F1] border border-[#EFECE6] dark:border-white/10 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>ย้อนกลับ</span>
                  </button>

                  <div className="text-xs text-[#8C857B] dark:text-[#9A9A9A] font-mono hidden sm:block">
                    ขั้นตอน {activeStep} จาก 4
                  </div>

                  <button
                    type="button"
                    disabled={activeStep === 4 && (!isReadyToPublish || isStartingPipeline)}
                    onClick={() => {
                      if (activeStep < 4) {
                        setActiveStep((prev) => Math.min(4, prev + 1));
                      } else {
                        handleStartPipeline();
                      }
                    }}
                    className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition ${
                      activeStep === 4 && (!isReadyToPublish || isStartingPipeline)
                        ? 'bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 text-[#8C857B] dark:text-[#666666] cursor-not-allowed'
                        : 'bg-[#FF7A00] hover:bg-[#E86E00] text-white cursor-pointer'
                    }`}
                  >
                    {activeStep === 4 && isStartingPipeline ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-white" />
                        <span>กำลังส่งเผยแพร่...</span>
                      </>
                    ) : activeStep === 4 &&
                      (currentStatus === 'PROCESSING' ||
                        currentStatus === 'TRANSCODING' ||
                        currentStatus === 'QUEUED') ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>กำลังแปลงสตรีม ({transcodeProgress}%)</span>
                      </>
                    ) : (
                      <>
                        <span>
                          {activeStep === 4 ? 'ยืนยันและเผยแพร่วิดีโอ' : 'ถัดไป'}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>

                {/* Collapsible System Activity Logs */}
                <UploadLogs
                  logs={logs}
                  onClearLogs={() => setLogs([])}
                />
              </div>

              {/* Left Column on Desktop, Second on Mobile: Video Preview & Cloud Status */}
              <div className="col-span-12 lg:col-span-4 order-2 lg:order-1">
                <UploadSidebar
                  file={file}
                  fileDetails={fileDetails}
                  thumbnailUrl={thumbnailUrl}
                  currentStatus={currentStatus}
                  transcodeProgress={transcodeProgress}
                  stageDetail={stageDetail}
                  uploadStats={uploadStats}
                  isUploading={isUploading}
                  isRawUploaded={isRawUploaded}
                  audioStatus={audioStatus}
                  subtitleStatus={subtitleStatus}
                  subtitleMeta={subtitleMeta}
                  spriteSheetStatus={spriteSheetStatus}
                  ratingCheckStatus={ratingCheckStatus}
                  contentRating={contentRating}
                  thumbnailStatus={thumbnailStatus}
                  runnerSpecs={runnerSpecs}
                  workerDetails={latestWorkerBySource}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Safe Cancel Confirmation Modal */}
      {showCancelModal && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancelModalTitle"
        >
          <div className="w-full max-w-md bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/15 rounded-2xl p-6 shadow-2xl space-y-4">
            <div>
              <h3 id="cancelModalTitle" className="text-base font-bold text-[#212529] dark:text-[#F1F1F1]">
                ยืนยันการยกเลิกและลบงานนี้?
              </h3>
              <p className="text-xs sm:text-sm text-[#6C655D] dark:text-[#AAAAAA] mt-1.5 leading-relaxed">
                ไฟล์วิดีโอที่อัปโหลดขึ้น OneDrive และข้อมูลชั่วคราวของงานนี้จะถูกลบออกจากสตูดิโอ และไม่สามารถกู้คืนได้
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isCancelling}
                onClick={() => setShowCancelModal(false)}
                className="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] text-[#212529] dark:text-[#F1F1F1] border border-[#EFECE6] dark:border-white/10 transition cursor-pointer"
              >
                เก็บงานไว้ก่อน
              </button>
              <button
                type="button"
                disabled={isCancelling}
                onClick={async () => {
                  await handleCancelUpload();
                  setShowCancelModal(false);
                }}
                className="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white transition flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isCancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isCancelling ? 'กำลังลบงาน...' : 'ยืนยันลบงาน'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
