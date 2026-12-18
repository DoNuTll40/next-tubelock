'use client';

import React, { useState, useEffect, useEffectEvent, useRef, useMemo, useId } from 'react';
import { createPortal } from 'react-dom';
import { Activity, AlertTriangle, Check, Copy, X } from 'lucide-react';
import { getMediaBufferAhead } from '@/lib/hiResAudio.mjs';
import { diagnosePlayback, samplePlaybackFrames, summarizePlaybackWindows } from '@/lib/playbackFrames.mjs';
import { getHlsTrackColorInfo, isHdrLevel } from '@/lib/playerQuality.mjs';
import { encodeVideoSlug } from '@/lib/videoUtils';
import styles from './PlayerStatsModal.module.css';

const HISTORY_SECONDS = 28;
const GRAPH_HEIGHT = 16;
const GRAPH_PADDING = 2;

function SignalHistory({ values, metric, label }) {
  const peak = Math.max(1, ...values);
  const firstSlot = HISTORY_SECONDS - values.length;
  const baseline = GRAPH_HEIGHT - GRAPH_PADDING;
  const maxBarHeight = baseline - GRAPH_PADDING;
  // Batch all history bars into two strokes instead of reconciling 84 SVG nodes.
  let bars = '';
  let idle = '';
  values.forEach((value, index) => {
    if (value == null) return;
    const x = firstSlot + index + 0.5;
    const height = value === 0 ? 0.1 : Math.max(1, (value / peak) * maxBarHeight);
    const path = `M${x} ${baseline}v-${height.toFixed(2)}`;
    if (value === 0) idle += path;
    else bars += path;
  });

  return (
    <svg
      className={styles.graph}
      data-history={metric}
      viewBox={`0 0 ${HISTORY_SECONDS} ${GRAPH_HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${label} ย้อนหลัง ${HISTORY_SECONDS} วินาที`}
    >
      <title>{`${label} · 1 แท่งต่อวินาที`}</title>
      {bars && <path d={bars} fill="none" vectorEffect="non-scaling-stroke" />}
      {idle && <path d={idle} fill="none" vectorEffect="non-scaling-stroke" data-idle />}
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
  ambientEnabled = false,
  ambientTransitionRef,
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
  const [stats, setStats] = useState({
    viewport: '0x0',
    dpr: '1.0',
    optimalRes: '0x0',
    currentRes: '0x0',
    bufferHealth: 0,
    hiResBufferHealth: 0,
    realtimeFps: null,
    droppedFrames: null,
    totalFrames: null,
    dropRate: '—',
    protocol: '—',
    activeCodec: '—',
    colorInfo: '—',
    isAtmosTrack: false,
    isHdr: false,
    isHeavyCodec: false,
    connectionSpeedKbps: null,
    videoBitrateKbps: null,
    networkHistory: [],
    history: [],
    volumeNormalized: '100% / 100%',
    sCPN: '',
    date: '',
  });

  const scpnRef = useRef('');
  const copyTimeoutRef = useRef(null);
  const recentWindows = useRef([]);
  // Ambient can be temporarily hidden while the viewport changes. Keep the
  // same frame baseline across that change so we can see the actual drops.
  const readAmbient = useEffectEvent(() => ambientEnabled);

  useEffect(() => () => clearTimeout(copyTimeoutRef.current), []);

  // Sample live FPS on the existing stats timer. Keep Dropped cumulative,
  // even across scrolls, pauses and seeks that interrupt an FPS sample.
  useEffect(() => {
    const v = video?.current;
    if (!showStats || !v) return;

    let inView = true;
    let previousFrames = samplePlaybackFrames(v);
    let lastHeight = v.videoHeight;
    let waiting = false;
    let fullscreenChange = null;
    let rotated = false;
    const orientation = isMobileView ? window.matchMedia('(orientation: landscape)') : null;
    const onRotation = () => { rotated = true; };
    const onFullscreen = () => {
      const full = document.fullscreenElement || document.webkitFullscreenElement;
      if (!full || full === containerRef.current) fullscreenChange = full ? 'enter' : 'exit';
    };
    if (isMobileView) {
      orientation.addEventListener?.('change', onRotation);
      window.addEventListener('orientationchange', onRotation);
      document.addEventListener('fullscreenchange', onFullscreen);
      document.addEventListener('webkitfullscreenchange', onFullscreen);
    }
    let tasks = null;
    let longest = 0;
    const collect = entries => {
      for (const entry of entries) {
        if (previousFrames?.time != null && entry.startTime >= previousFrames.time) {
          longest = Math.max(longest, entry.duration);
        }
      }
    };
    if (isMobileView && window.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
      tasks = new PerformanceObserver(list => collect(list.getEntries()));
      tasks.observe({ type: 'longtask' });
    }
    const onWaiting = () => { waiting = true; };
    const resetFps = () => {
      fullscreenChange = null;
      rotated = false;
      previousFrames = null;
      waiting = false;
      longest = 0;
    };
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('ratechange', resetFps);
    v.addEventListener('emptied', resetFps);
    v.addEventListener('pause', resetFps);
    v.addEventListener('seeking', resetFps);
    document.addEventListener('visibilitychange', resetFps);
    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
          inView = entries.at(-1).isIntersecting;
          if (!inView) resetFps();
        })
      : null;
    observer?.observe(v);

    if (!scpnRef.current) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      const chunk = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      scpnRef.current = `${chunk()} ${chunk()} ${chunk()} ${chunk()}`;
    }

    const interval = setInterval(() => {
      // Do not repaint the graphs while the player is offscreen. The next
      // poll still reads the full browser counters, including any real drops.
      if (!inView || document.hidden) return;
      const c = containerRef?.current;
      const hls = hlsRef?.current;
      if (!c) return;

      const monitor = hlsNetworkActivityRef?.current;
      const activity = monitor?.hls === hls ? monitor?.collector.read() : null;
      const videoBitrateKbps = monitor?.hls === hls && !v.seeking
        ? monitor?.getVideoBitrate(v.currentTime) ?? null
        : null;

      const audio = hiResAudioRef?.current;
      const bufferHealth = getMediaBufferAhead(v, v.currentTime);
      const hiResBufferHealth = isHiResActive ? getMediaBufferAhead(audio, v.currentTime) : 0;

      const frames = samplePlaybackFrames(v, previousFrames);
      const baseline = previousFrames;
      const { dropped, total } = frames;

      const isHls = src?.startsWith('blob:') || src?.includes('.m3u8') || src?.includes('playlist');
      const currentLevel = hls?.levels?.[hls.currentLevel];
      const colorInfo = getHlsTrackColorInfo(currentLevel);
      const isAtmosTrack = currentLevel?.attrs?.AUDIO === 'tubelock-atmos';
      const levelVideoCodec = String(currentLevel?.videoCodec || '');
      const activeCodec = levelVideoCodec
        ? (levelVideoCodec.toLowerCase().startsWith('av01') ? 'av01' : levelVideoCodec.split('.')[0])
        : (isHls && !currentLevel ? '—' : codec || '—');

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const dropRate = total > 0 && dropped != null ? ((dropped / total) * 100).toFixed(1) + '%' : '—';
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
      if (tasks) collect(tasks.takeRecords());
      const diagnostic = isMobileView ? diagnosePlayback(baseline, frames, {
        at: Number(v.currentTime.toFixed(2)), height: v.videoHeight, codec: activeCodec,
        rate: v.playbackRate, ambient: readAmbient(), hdr: isHdrLevel(currentLevel),
        fullscreenChange, rotated,
        buffer: Number(bufferHealth.toFixed(2)), waiting: waiting || v.readyState < 3,
        switched: Boolean(lastHeight && lastHeight !== v.videoHeight),
        longTaskMs: tasks ? Math.round(longest) : null,
        kbps: hls?.bandwidthEstimate > 0 ? connectionSpeedKbps : null,
        bitrate: videoBitrateKbps, loadedKB: activity?.history?.at(-1) ?? null,
      }, ambientTransitionRef?.current) : null;
      if (diagnostic) {
        recentWindows.current.push(diagnostic);
        if (recentWindows.current.length > 60) recentWindows.current.shift();
      }
      previousFrames = frames;
      fullscreenChange = null;
      rotated = false;
      lastHeight = v.videoHeight;
      waiting = false;
      longest = 0;
      const sample = { connectionSpeedKbps, bufferHealth };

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
        realtimeFps: frames.fps,
        diagnostic,
        dropEvents: diagnostic?.dropped
          ? [...(prev.dropEvents || []).slice(-14), diagnostic]
          : prev.dropEvents,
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
        videoBitrateKbps,
        volumeNormalized: `${volPct}% / ${volPct}%`,
        sCPN: scpnRef.current,
        date: new Date().toString(),
      }));
    }, 1000);

    return () => {
      clearInterval(interval);
      orientation?.removeEventListener?.('change', onRotation);
      window.removeEventListener('orientationchange', onRotation);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('webkitfullscreenchange', onFullscreen);
      observer?.disconnect();
      tasks?.disconnect();
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('ratechange', resetFps);
      v.removeEventListener('emptied', resetFps);
      v.removeEventListener('pause', resetFps);
      v.removeEventListener('seeking', resetFps);
      document.removeEventListener('visibilitychange', resetFps);
    };
  }, [showStats, video, hlsRef, hlsNetworkActivityRef, containerRef, src, codec, fps, isHiResActive, hiResAudioRef, isMobileView, ambientTransitionRef]);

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

  const realtimeFps = isPlaying ? (stats.realtimeFps?.toFixed(1) ?? '—') : '0.0';
  const currentFpsNumber = stats.realtimeFps ?? 0;
  const targetFpsNumber = parseFloat(fps) || 30;
  const connectionLabel = stats.connectionSpeedKbps == null ? '—' : `${stats.connectionSpeedKbps.toLocaleString()} Kbps`;
  const latestActivity = stats.networkHistory.at(-1);
  const activityLabel = latestActivity == null ? '—' : `${latestActivity.toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
  const aspectLabel = `${videoRatio?.toFixed?.(3) || '1.778'}:1 / ${aspectMode.toUpperCase()}`;
  const bitrateLabel = stats.videoBitrateKbps == null ? '—' : `${stats.videoBitrateKbps.toLocaleString()} Kbps`;

  const handleCopy = async () => {
    const text = [
      `Video ID / sCPN: ${displayVideoId || 'N/A'} / ${stats.sCPN || 'N/A'}`,
      `Viewport / Frames: ${stats.viewport}*${stats.dpr} / ${stats.droppedFrames ?? '—'} dropped of ${stats.totalFrames ?? '—'} (${stats.dropRate})`,
      `Current / Optimal Res: ${stats.currentRes}@${fps || 30} / ${stats.optimalRes}@${fps || 30}`,
      `Volume / Normalized: ${stats.volumeNormalized}`,
      `Codecs: ${stats.activeCodec || codec} (${stats.protocol})`,
      `Audio: ${audioDisplay.text}`,
      `Color: ${stats.colorInfo}`,
      `Aspect Ratio / Fit: ${aspectLabel}`,
      `Connection Speed: ${connectionLabel}`,
      `Video Bitrate: ${bitrateLabel}`,
      `Network Activity: ${activityLabel}`,
      `Buffer Health (Video): ${stats.bufferHealth.toFixed(2)} s`,
      ...(isHiResActive ? [`Hi-Res Buffer: ${stats.hiResBufferHealth.toFixed(2)} s`] : []),
      `Live FPS: ${realtimeFps} / ${fps || 30} fps`,
      `Date: ${stats.date || new Date().toString()}`,
      ...(isMobileView ? [
        'Last 60 playback intervals (1×, buffered, stable quality, fade = overlapping Ambient transition):',
        ...summarizePlaybackWindows(recentWindows.current),
        'Recent drops (media seconds, newest last, null = unavailable):',
        ...(stats.dropEvents || []).map(event => JSON.stringify(event)),
      ] : []),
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
  const droppedLabel = `${stats.droppedFrames ?? '—'}/${stats.totalFrames ?? '—'} (${stats.dropRate})`;
  const live = stats.diagnostic;
  const last = stats.dropEvents?.at(-1);
  const droppedTone = (isMobileView ? live?.dropped : stats.droppedFrames > 10) ? 'low' : undefined;
  const liveLabel = live?.total ? `+${live.dropped}/${live.total} (${live.percent}%)`
    : stats.droppedFrames == null && hasSample ? 'ไม่รองรับ' : '—';
  const lastTime = last ? `${Math.floor(last.at / 60)}:${String(Math.floor(last.at % 60)).padStart(2, '0')}` : '';
  const diagnosis = live?.dropped ? live.signal
    : live?.waiting ? live.signal
    : last ? `${lastTime} · ตก ${last.dropped} · ${last.signal}`
    : live?.total ? 'ยังไม่พบเฟรมตก' : 'รอข้อมูลขณะเล่น';
  const audioLabel = audioDisplay.text.replace(' Surround', '').replace(' (Lossless)', '');
  const currentResolution = `${stats.currentRes}@${targetFpsNumber}`;
  const optimalResolution = `${stats.optimalRes}@${targetFpsNumber}`;
  const resolutionLabel = `${currentResolution} / ${optimalResolution}`;
  const protocolLabel = isMobileView ? stats.protocol.replace('HLS Adaptive Bitrate', 'HLS ABR').replace('Direct MP4 Stream', 'Direct MP4') : stats.protocol;
  const idRow = ['Video ID / sCPN', `${displayVideoId} / ${stats.sCPN || '—'}`];
  const fpsRow = ['Live FPS', `${realtimeFps} / ${targetFpsNumber} fps`, fpsTone];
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
    ['Video Bitrate', bitrateLabel],
    ...hiResRows,
    audioRow,
    ['รอบล่าสุด', liveLabel, droppedTone],
    ['วิเคราะห์', diagnosis, droppedTone],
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
    ['Video Bitrate', bitrateLabel],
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
              <AlertTriangle aria-hidden="true" /> AV1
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

      <div>
        <dl className={styles.rows}>
          {rows.map(([label, value, tone, metric]) => (
            <div key={label} data-wide={Boolean(metric) || label === 'Video ID / sCPN' || label === 'Audio' || label === 'Date' || label === 'วิเคราะห์' || label === 'รอบล่าสุด' || undefined}>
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
