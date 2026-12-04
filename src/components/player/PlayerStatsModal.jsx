'use client';

import React, { useState, useEffect, useRef, useMemo, useId } from 'react';
import { createPortal } from 'react-dom';
import { Activity, AlertTriangle, Check, Copy, X } from 'lucide-react';
import { getMediaBufferAhead } from '@/lib/hiResAudio.mjs';
import { getHlsTrackColorInfo, isHdrLevel } from '@/lib/playerQuality.mjs';
import { encodeVideoSlug } from '@/lib/videoUtils';
import styles from './PlayerStatsModal.module.css';

const HISTORY_SECONDS = 28;
const GRAPH_HEIGHT = 16;
const BAR_STEP = 4;

function SignalHistory({ values, metric, label }) {
  const peak = Math.max(1, ...values);
  const firstSlot = HISTORY_SECONDS - values.length;

  return (
    <svg
      className={styles.graph}
      data-history={metric}
      viewBox={`0 0 ${HISTORY_SECONDS * BAR_STEP} ${GRAPH_HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${label} ย้อนหลัง ${HISTORY_SECONDS} วินาที`}
    >
      <title>{`${label} · 1 แท่งต่อวินาที`}</title>
      {values.map((value, index) => {
        if (value == null) return null;
        const height = Math.max(1, value / peak * GRAPH_HEIGHT);
        const slot = firstSlot + index;
        return <rect key={slot} x={slot * BAR_STEP} y={GRAPH_HEIGHT - height} width={BAR_STEP - 1} height={height} />;
      })}
    </svg>
  );
}

export default function PlayerStatsModal({
  showStats,
  setShowStats,
  video,
  hlsRef,
  hlsNetworkActivityRef,
  containerRef,
  hasTopBar = false,
  isMobileView = false,
  displayBelow = false,
  videoRatio = 1.777,
  aspectMode = 'fit',
  isPlaying,
  fps = 30,
  codec = 'h264',
  audioChannels = null,
  audioLayout = null,
  hiResAudio = null,
  isHiResActive = false,
  hiResStatus = 'idle',
  hiResAudioRef = null,
  videoId = '',
  videoSlug = '',
  videoCategory = '',
  src = '',
  showToast,
}) {
  const titleId = useId();
  const [copied, setCopied] = useState(false);
  const [realtimeFps, setRealtimeFps] = useState('0.0');
  const [stats, setStats] = useState({
    viewport: '0x0',
    dpr: '1.0',
    optimalRes: '0x0',
    currentRes: '0x0',
    bufferHealth: 0,
    hiResBufferHealth: 0,
    droppedFrames: 0,
    totalFrames: 0,
    dropRate: '0.0%',
    protocol: '—',
    activeCodec: '—',
    colorInfo: '—',
    isAtmosTrack: false,
    isHdr: false,
    isHeavyCodec: false,
    connectionSpeedKbps: null,
    streamBitrateKbps: 4500,
    networkHistory: [],
    history: [],
    volumeNormalized: '100% / 100%',
    sCPN: '',
    date: '',
  });

  const scpnRef = useRef('');
  const rvfcIdRef = useRef(null);
  const frameCountRef = useRef(0);
  const lastFpsTimeRef = useRef(0);
  const copyTimeoutRef = useRef(null);
  const scrollBodyRef = useRef(null);
  const rowsRef = useRef(null);

  useEffect(() => () => clearTimeout(copyTimeoutRef.current), []);

  useEffect(() => {
    const body = scrollBodyRef.current;
    const rows = rowsRef.current;
    if (!isMobileView || !showStats || !body || !rows || typeof ResizeObserver === 'undefined') return;

    const updateScrollable = () => body.toggleAttribute('data-scrollable', body.scrollHeight > body.clientHeight);
    const observer = new ResizeObserver(updateScrollable);
    observer.observe(body);
    observer.observe(rows);
    updateScrollable();
    return () => observer.disconnect();
  }, [isMobileView, showStats, stats.isHeavyCodec]);

  // 1. ISOLATED FPS TELEMETRY (Only re-renders PlayerStatsModal, ZERO VideoPlayer re-renders!)
  useEffect(() => {
    const v = video?.current;
    if (!showStats || !v || !isPlaying) {
      if (rvfcIdRef.current && v?.cancelVideoFrameCallback) {
        v.cancelVideoFrameCallback(rvfcIdRef.current);
      }
      return;
    }

    frameCountRef.current = 0;
    lastFpsTimeRef.current = performance.now();

    const handleVideoFrame = (now) => {
      frameCountRef.current += 1;
      const elapsed = now - lastFpsTimeRef.current;

      if (elapsed >= 500) {
        const measuredFps = frameCountRef.current / (elapsed / 1000);
        setRealtimeFps(measuredFps.toFixed(1));
        frameCountRef.current = 0;
        lastFpsTimeRef.current = now;
      }

      if (video?.current && 'requestVideoFrameCallback' in video.current) {
        rvfcIdRef.current = video.current.requestVideoFrameCallback(handleVideoFrame);
      }
    };

    if ('requestVideoFrameCallback' in v) {
      rvfcIdRef.current = v.requestVideoFrameCallback(handleVideoFrame);
    }

    return () => {
      if (rvfcIdRef.current && v?.cancelVideoFrameCallback) {
        v.cancelVideoFrameCallback(rvfcIdRef.current);
      }
    };
  }, [showStats, isPlaying, video]);

  // 2. ISOLATED TELEMETRY POLLING INTERVAL (1s)
  useEffect(() => {
    if (!showStats) return;

    if (!scpnRef.current) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      const chunk = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      scpnRef.current = `${chunk()} ${chunk()} ${chunk()} ${chunk()}`;
    }

    const interval = setInterval(() => {
      const v = video?.current;
      const c = containerRef?.current;
      const hls = hlsRef?.current;
      if (!v || !c) return;

      const monitor = hlsNetworkActivityRef?.current;
      const activity = monitor?.hls === hls ? monitor?.collector.read() : null;

      const audio = hiResAudioRef?.current;
      const bufferHealth = getMediaBufferAhead(v, v.currentTime);
      const hiResBufferHealth = isHiResActive ? getMediaBufferAhead(audio, v.currentTime) : 0;

      let dropped = 0;
      let total = 0;
      if (typeof v.getVideoPlaybackQuality === 'function') {
        const quality = v.getVideoPlaybackQuality();
        dropped = quality.droppedVideoFrames;
        total = quality.totalVideoFrames;
      } else {
        dropped = v.webkitDroppedFrameCount || 0;
      }

      const isHls = src?.startsWith('blob:') || src?.includes('.m3u8') || src?.includes('playlist');
      const currentLevel = hls?.levels?.[hls.currentLevel];
      const colorInfo = getHlsTrackColorInfo(currentLevel);
      const isAtmosTrack = currentLevel?.attrs?.AUDIO === 'tubelock-atmos';
      const levelVideoCodec = String(currentLevel?.videoCodec || '');
      const activeCodec = levelVideoCodec
        ? (levelVideoCodec.toLowerCase().startsWith('av01') ? 'av01' : levelVideoCodec.split('.')[0])
        : (isHls && !currentLevel ? '—' : codec || '—');

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const dropRate = total > 0 ? ((dropped / total) * 100).toFixed(1) + '%' : '0.0%';
      const isAv1or4K =
        (activeCodec.toLowerCase().includes('av1') || activeCodec.toLowerCase().includes('av01')) &&
        (v.videoWidth >= 2500 || Number(fps) >= 50);

      // Connection speed from live HLS bandwidth estimator
      let bandwidthBps = 0;
      if (hls?.bandwidthEstimate && hls.bandwidthEstimate > 0) {
        bandwidthBps = hls.bandwidthEstimate;
      } else if (typeof navigator !== 'undefined' && navigator.connection?.downlink) {
        bandwidthBps = navigator.connection.downlink * 1000 * 1000;
      }
      const connectionSpeedKbps = bandwidthBps > 0 ? Math.round(bandwidthBps / 1000) : null;
      const sample = { connectionSpeedKbps, bufferHealth };

      // Stream Bitrate: Live VBR from latest fragment if available, else current level bitrate
      let streamBitrate = activity?.bitrateKbps || 0;
      if (!streamBitrate && hls?.levels && hls.currentLevel >= 0) {
        const lvl = hls.levels[hls.currentLevel];
        if (lvl?.bitrate) streamBitrate = Math.round(lvl.bitrate / 1000);
      }
      if (!streamBitrate) {
        const h = v.videoHeight || 1080;
        streamBitrate = h >= 2160 ? 18000 : h >= 1440 ? 10000 : h >= 1080 ? 4500 : h >= 720 ? 2500 : 1200;
      }

      const activeAudioEl = isHiResActive && audio ? audio : v;
      const volPct = Math.round((activeAudioEl.muted ? 0 : activeAudioEl.volume) * 100);

      setStats((prev) => ({
        ...prev,
        viewport: `${c.clientWidth}x${c.clientHeight}`,
        dpr: dpr.toFixed(1),
        optimalRes: `${v.videoWidth || 1920}x${v.videoHeight || 1080}`,
        currentRes: `${v.videoWidth || 1920}x${v.videoHeight || 1080}`,
        bufferHealth,
        hiResBufferHealth,
        droppedFrames: dropped,
        totalFrames: total,
        dropRate,
        protocol: isHls ? (hls ? 'HLS Adaptive Bitrate' : 'Native HLS') : 'Direct MP4 Stream',
        activeCodec,
        colorInfo,
        isAtmosTrack,
        isHdr: isHdrLevel(currentLevel),
        isHeavyCodec: isAv1or4K,
        connectionSpeedKbps,
        networkHistory: activity?.history ?? [],
        history: [...prev.history.slice(-(HISTORY_SECONDS - 1)), sample],
        streamBitrateKbps: streamBitrate,
        volumeNormalized: `${volPct}% / ${volPct}%`,
        sCPN: scpnRef.current,
        date: new Date().toString(),
      }));
    }, 1000);

    return () => clearInterval(interval);
  }, [showStats, video, hlsRef, hlsNetworkActivityRef, containerRef, src, codec, fps, isHiResActive, hiResAudioRef]);

  const displayVideoId = useMemo(() => {
    if (videoSlug && videoSlug !== 'undefined' && videoSlug !== 'null') return videoSlug;
    const str = String(videoId || '').trim();
    if (!str || str === 'undefined' || str === 'null') return 'N/A';
    if (str.startsWith('v_')) return str;
    if (/^\d+$/.test(str)) {
      const slug = encodeVideoSlug(str, videoCategory);
      if (slug) return slug;
    }
    return str;
  }, [videoId, videoSlug, videoCategory]);

  const audioDisplay = useMemo(() => {
    if (stats.isAtmosTrack && !isHiResActive) {
      return { text: 'Dolby Digital Plus • แทร็ก Dolby Atmos (JOC)', isSurround: true, isHiRes: false };
    }
    const selectedHiRes = isHiResActive ? hiResAudio : null;
    const ch = selectedHiRes?.channels ?? (audioChannels != null ? Number(audioChannels) : null);
    const layout = String(selectedHiRes?.layout || audioLayout || '').toLowerCase();
    const channelLabel =
      ch === 0 || layout === 'none'
        ? 'ไม่มีเสียง (Silent)'
        : ch >= 7 || layout.includes('7.1')
        ? '7.1 Surround (8ch)'
        : (ch >= 3 && ch <= 6) || layout.includes('5.1')
        ? '5.1 Surround (6ch)'
        : ch === 1 || layout === 'mono'
        ? 'Mono (1.0)'
        : 'Stereo (2.0)';
    const isSurround = ch >= 3 || layout.includes('5.1') || layout.includes('7.1');

    if (selectedHiRes) {
      const rateKhz = selectedHiRes.sampleRate
        ? (selectedHiRes.sampleRate / 1000).toFixed(selectedHiRes.sampleRate % 1000 === 0 ? 0 : 1)
        : '48';
      const format = selectedHiRes.format === 'flac' ? 'FLAC' : 'PCM WAV';
      const status = hiResStatus === 'loading' ? ' • กำลังบัฟเฟอร์' : hiResStatus === 'error' ? ' • โหลดเสียงไม่ได้' : '';
      return {
        text: `${format} ${selectedHiRes.bits || 24}-bit/${rateKhz}kHz • ${channelLabel} (Lossless)${status}`,
        isSurround,
        isHiRes: true,
      };
    }

    if (ch === 0 || layout === 'none') {
      return { text: channelLabel, isSurround: false, isHiRes: false };
    }
    const hiResFormat = hiResAudio?.format === 'flac' ? 'FLAC' : 'WAV';
    const suffix = hiResAudio?.url ? ` • [Hi-Res ${hiResFormat} พร้อมใช้]` : '';
    return { text: `AAC • ${channelLabel}${suffix}`, isSurround, isHiRes: false };
  }, [audioChannels, audioLayout, hiResAudio, isHiResActive, hiResStatus, stats.isAtmosTrack]);

  if (!showStats) return null;

  const currentFpsNumber = parseFloat(realtimeFps) || 0;
  const targetFpsNumber = parseFloat(fps) || 30;
  const connectionLabel = stats.connectionSpeedKbps == null ? '—' : `${stats.connectionSpeedKbps.toLocaleString()} Kbps`;
  const latestActivity = stats.networkHistory.at(-1);
  const activityLabel = latestActivity == null ? '—' : `${latestActivity.toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
  const aspectLabel = `${videoRatio?.toFixed?.(3) || '1.778'}:1 / ${aspectMode.toUpperCase()}`;

  const handleCopy = async () => {
    const text = [
      `Video ID / sCPN: ${displayVideoId || 'N/A'} / ${stats.sCPN || 'N/A'}`,
      `Viewport / Frames: ${stats.viewport}*${stats.dpr} / ${stats.droppedFrames} dropped of ${stats.totalFrames} (${stats.dropRate})`,
      `Current / Optimal Res: ${stats.currentRes}@${fps || 30} / ${stats.optimalRes}@${fps || 30}`,
      `Volume / Normalized: ${stats.volumeNormalized}`,
      `Codecs: ${stats.activeCodec || codec} (${stats.protocol})`,
      `Audio: ${audioDisplay.text}`,
      `Color: ${stats.colorInfo}`,
      `Aspect Ratio / Fit: ${aspectLabel}`,
      `Connection Speed: ${connectionLabel}`,
      `Stream Bitrate: ${stats.streamBitrateKbps.toLocaleString()} Kbps (VBR)`,
      `Network Activity: ${activityLabel}`,
      `Buffer Health (Video): ${stats.bufferHealth.toFixed(2)} s`,
      ...(isHiResActive ? [`Hi-Res Buffer: ${stats.hiResBufferHealth.toFixed(2)} s`] : []),
      `Live FPS: ${isPlaying ? realtimeFps : '0.0'} / ${fps || 30} fps`,
      `Date: ${stats.date || new Date().toString()}`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      showToast?.('คัดลอกข้อมูลสถิติแล้ว');
      clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast?.('คัดลอกข้อมูลสถิติไม่สำเร็จ');
    }
  };

  const hasSample = Boolean(stats.date);
  const fpsTone = isPlaying && currentFpsNumber > 0 && currentFpsNumber < targetFpsNumber - 4 ? 'low' : undefined;
  const viewportLabel = `${stats.viewport.replace('x', '×')}@${stats.dpr}×`;
  const droppedLabel = `${stats.droppedFrames}/${stats.totalFrames} (${stats.dropRate})`;
  const droppedTone = stats.droppedFrames > 10 ? 'low' : undefined;
  const audioLabel = audioDisplay.text.replace(' Surround', '').replace(' (Lossless)', '');
  const currentResolution = `${stats.currentRes}@${targetFpsNumber}`;
  const optimalResolution = `${stats.optimalRes}@${targetFpsNumber}`;
  const resolutionLabel = `${currentResolution} / ${optimalResolution}`;
  const protocolLabel = isMobileView ? stats.protocol.replace('HLS Adaptive Bitrate', 'HLS ABR').replace('Direct MP4 Stream', 'Direct MP4') : stats.protocol;
  const bitrateLabel = hasSample ? `${stats.streamBitrateKbps.toLocaleString()} Kbps · VBR` : '—';
  const idRow = ['Video ID / sCPN', `${displayVideoId} / ${stats.sCPN || '—'}`];
  const fpsRow = ['Live FPS', `${isPlaying ? realtimeFps : '0.0'} / ${targetFpsNumber} fps`, fpsTone];
  const codecRow = ['Codecs', hasSample ? `${stats.activeCodec.toUpperCase()} · ${protocolLabel}` : '—'];
  const audioRow = ['Audio', audioLabel, audioDisplay.isHiRes ? 'amber' : audioDisplay.isSurround ? 'cyan' : undefined];
  const colorRow = ['Color', stats.colorInfo, stats.isHdr ? 'amber' : undefined];
  const hiResRows = isHiResActive ? [['Hi-Res Buffer', `${stats.hiResBufferHealth.toFixed(2)} s`]] : [];
  const dateRow = ['Date', stats.date.replace(/ \([^)]+\)$/, '') || '—'];
  const signalRows = [
    ['Connection Speed', connectionLabel, 'blue', 'connectionSpeedKbps'],
    ['Network Activity', activityLabel, 'cyan', 'networkActivityKB'],
    ['Buffer Health', hasSample ? stats.bufferHealth.toFixed(2) + ' s' : '—', 'amber', 'bufferHealth'],
  ];
  const rows = isMobileView ? [
    idRow,
    ['Viewport', hasSample ? viewportLabel : '—'],
    ['Dropped', hasSample ? droppedLabel : '—', droppedTone],
    ['Res / Target', hasSample ? (currentResolution === optimalResolution ? currentResolution : resolutionLabel) : '—'],
    fpsRow,
    ...signalRows,
    ['Volume', stats.volumeNormalized],
    codecRow,
    colorRow,
    ['Aspect / Fit', aspectLabel],
    ['Bitrate', bitrateLabel],
    ...hiResRows,
    audioRow,
    dateRow,
  ] : [
    idRow,
    ['Viewport / Dropped', hasSample ? `${viewportLabel} · ${droppedLabel}` : '—', droppedTone],
    ['Current / Optimal Res', hasSample ? resolutionLabel : '—'],
    fpsRow,
    ['Volume / Normalized', stats.volumeNormalized],
    codecRow,
    audioRow,
    colorRow,
    ['Aspect Ratio / Fit', aspectLabel],
    ['Stream Bitrate', bitrateLabel],
    ...signalRows,
    ...hiResRows,
    dateRow,
  ];
  const av1Warning = 'AV1 อาจกระตุกบนอุปกรณ์ที่ต้องถอดรหัสด้วย CPU';

  const belowSlot = displayBelow && typeof document !== 'undefined' ? document.getElementById('player-stats-slot') : null;
  const panel = (
    <section
      className={styles.panel}
      data-top-bar={hasTopBar || undefined}
      data-mobile={isMobileView || undefined}
      data-below={Boolean(belowSlot) || undefined}
      aria-labelledby={titleId}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
          event.stopPropagation();
        }
      }}
    >
      <header className={styles.header}>
        <h4 id={titleId}><Activity aria-hidden="true" />สถิติสำหรับเด็กเนิร์ด</h4>
        <div className={styles.actions}>
          {isMobileView && stats.isHeavyCodec && (
            <span className={styles.compactWarning} aria-label={av1Warning} title={av1Warning}>
              <AlertTriangle aria-hidden="true" /> AV1 · CPU
            </span>
          )}
          <button
            type="button"
            data-copied={copied || undefined}
            aria-label={copied ? 'คัดลอกแล้ว' : 'คัดลอกข้อมูลสถิติ'}
            title={copied ? 'คัดลอกแล้ว' : 'คัดลอกข้อมูลสถิติ'}
            onClick={handleCopy}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? 'คัดลอกแล้ว' : 'คัดลอก'}</span>
          </button>
          <button type="button" aria-label="ปิดสถิติ" title="ปิดสถิติ" onClick={() => setShowStats?.(false)}>
            <X aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className={styles.scrollBody} ref={scrollBodyRef}>
        <dl className={styles.rows} ref={rowsRef}>
          {rows.map(([label, value, tone, metric]) => (
            <div key={label} data-wide={Boolean(metric) || label === 'Video ID / sCPN' || label === 'Audio' || label === 'Date' || undefined}>
              <dt>{label}</dt>
              <dd data-tone={tone} className={metric ? styles.graphCell : undefined}>
                {metric && (
                  <SignalHistory
                    values={metric === 'networkActivityKB' ? stats.networkHistory : stats.history.map((sample) => sample[metric])}
                    metric={metric}
                    label={label}
                  />
                )}
                <span>{value}</span>
              </dd>
            </div>
          ))}
        </dl>

        {!isMobileView && stats.isHeavyCodec && (
          <p className={styles.warning}>
            <AlertTriangle aria-hidden="true" />
            <span><strong>AV1</strong> อาจกระตุกบนอุปกรณ์ที่ต้องถอดรหัสด้วย CPU</span>
          </p>
        )}
      </div>
    </section>
  );

  return belowSlot ? createPortal(panel, belowSlot) : panel;
}
