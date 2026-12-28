'use client';

import { useDeferredValue, useEffect, useState, useRef, useMemo } from 'react';
import {
  Captions,
  Plus,
  Upload,
  Download,
  Trash2,
  Wand2,
  CheckCircle2,
  Sparkles,
  Terminal,
  Loader2,
  ChevronDown,
  ChevronUp,
  AudioLines,
  Languages,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import studio from './SubtitleWorkspace.module.css';
import SubtitleGenerationCard from '@/components/SubtitleGenerationCard';
import Select from '@/components/ui/Select';
import {
  parseSrtCues,
  cuesToSrt,
  convertSrtToVtt,
  formatMsToSrtTimestamp,
} from '@/lib/subtitleUtils';
import { syncPartnerCueTiming } from '@/lib/subtitleTimeline.mjs';
import {
  VIDEO_LANGUAGES,
  QUICK_PICK_VIDEO_LANGUAGES,
  getVideoLanguage,
  normalizeVideoLanguageCode,
} from '@/lib/videoLanguages';

const SPOKEN_QUICK_PICKS = QUICK_PICK_VIDEO_LANGUAGES.filter((l) => !l.isNone);
const SPOKEN_SELECT_OPTIONS = VIDEO_LANGUAGES.filter((l) => !l.isNone).map((l) => ({
  value: l.code,
  label: l.label,
  desc: l.desc,
}));

const SubtitleWorkspace = dynamic(() => import('./SubtitleWorkspace'), {
  loading: () => <p className="p-3 text-xs" role="status">กำลังเปิดไทม์ไลน์เสียง…</p>,
});

function matchOriginalCues(translatedCues, originalCues) {
  const matches = new Map();
  const originals = [...originalCues].sort((a, b) => a.startMs - b.startMs);
  const ordered = translatedCues.map((cue, idx) => ({ cue, idx }))
    .sort((a, b) => a.cue.startMs - b.cue.startMs);
  let first = 0;
  for (const { cue, idx } of ordered) {
    while (first < originals.length && originals[first].endMs <= cue.startMs) first++;
    const texts = new Set();
    for (let i = first; i < originals.length && originals[i].startMs < cue.endMs; i++) {
      const original = originals[i];
      const overlap = Math.min(cue.endMs, original.endMs) - Math.max(cue.startMs, original.startMs);
      if (overlap > 0 && overlap >= Math.min(cue.endMs - cue.startMs, original.endMs - original.startMs) / 2) {
        texts.add(original.text);
      }
    }
    if (texts.size) matches.set(idx, [...texts].join('\n'));
  }
  return matches;
}

const SAMPLE_SRT = `1
00:00:01,000 --> 00:00:04,000
พิมพ์ข้อความซับไตเติลบรรทัดแรกที่นี่
`;

function triggerTextDownload(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function StudioSubtitlesTab({
  videoId,
  videoTitle = 'video',
  tracks = [],
  onChangeTracks,
  selectedIdx,
  setSelectedIdx,
  workspace,
  subtitleStatus = 'waiting',
  audioStatus = 'waiting',
  subtitleMeta = null,
  workerDetail = '',
  sourceLanguage = '',
  workerLogs = [],
  isDispatchingSubtitles = false,
  onRegenerateSubtitles = null,
}) {
  const { expanded, setExpanded } = workspace;
  const [timelineSearch, setTimelineSearch] = useState('');
  const deferredSearch = useDeferredValue(timelineSearch);
  const [undoSnapshot, setUndoSnapshot] = useState(null); // { trackKey, previousTracks, afterTracks, previousSrt, afterSrt, label, group }
  const [statusNotice, setStatusNotice] = useState('');
  const [showLogsOverride, setShowLogsOverride] = useState(null); // null = auto (open while running/failed)
  const [aiPicker, setAiPicker] = useState(null); // { lang: string, mode: 'resume' | 'fresh' }
  const logBoxRef = useRef(null);
  const replaceInputRef = useRef(null);
  const newTrackInputRef = useRef(null);

  const subtitleLogs = useMemo(() => {
    if (!Array.isArray(workerLogs)) return [];
    return workerLogs.filter((entry) => {
      const src = String(entry?.source || '').toLowerCase();
      return src === 'sub' || src === 'subtitles' || src === 'audio';
    });
  }, [workerLogs]);

  const safeIdx = selectedIdx >= 0 && selectedIdx < tracks.length ? selectedIdx : 0;
  const activeTrack = tracks[safeIdx] || null;
  const activeSrt = activeTrack?.srt || '';
  const activeTrackKey = activeTrack ? `${activeTrack.id ?? 'track'}-${safeIdx}` : 'none';

  const parsedCues = useMemo(() => {
    if (!activeSrt) return [];
    return parseSrtCues(activeSrt);
  }, [activeSrt]);

  const originalTrack = tracks.find((track) =>
    (track.isOriginal || ['original', 'orig'].includes(track.id)) && !track.isAutoTranslate && track.srt
  );
  const originalSrt = activeTrack !== originalTrack &&
    (activeTrack?.isAutoTranslate || activeTrack?.id === 'th') ? originalTrack?.srt : '';
  const originalCues = useMemo(() => originalSrt ? parseSrtCues(originalSrt) : [], [originalSrt]);
  const originalByIndex = useMemo(() =>
    originalCues.length ? matchOriginalCues(parsedCues, originalCues) : new Map(),
  [parsedCues, originalCues]);
  const trackCueCounts = useMemo(() => tracks.map((track) => parseSrtCues(track.srt || '').length), [tracks]);

  const filteredCues = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const mapped = parsedCues.map((cue, idx) => ({ cue, idx }));
    if (!q) return mapped;
    const hashNumberMatch = q.match(/^#(\d+)$/);
    return mapped.filter(({ cue, idx }) => {
      if (hashNumberMatch) {
        return String(idx + 1).startsWith(hashNumberMatch[1]);
      }
      if (String(idx + 1) === q) return true;
      if (cue.text.toLowerCase().includes(q)) return true;
      if (originalByIndex.get(idx)?.toLowerCase().includes(q)) return true;
      const startStr = formatMsToSrtTimestamp(cue.startMs).toLowerCase();
      const endStr = formatMsToSrtTimestamp(cue.endMs).toLowerCase();
      return startStr.includes(q) || endStr.includes(q);
    });
  }, [parsedCues, deferredSearch, originalByIndex]);

  const activeUndo =
    undoSnapshot &&
    undoSnapshot.trackKey === activeTrackKey &&
    (undoSnapshot.afterTracks
      ? undoSnapshot.afterTracks.length === tracks.length &&
        undoSnapshot.afterTracks.every((t, i) => t.srt === tracks[i]?.srt)
      : undoSnapshot.afterSrt === activeSrt)
      ? undoSnapshot
      : null;

  const updateTrackAt = (index, updater) => {
    // Once the user edits or replaces an SRT, honor its authored timings.
    const manual = updater.srt !== undefined && updater.srt !== tracks[index]?.srt;
    const flags = manual ? { isOriginal: false, isAutoTranslate: false } : {};
    const next = tracks.map((t, i) => (i === index ? { ...t, ...flags, ...updater } : t));
    onChangeTracks(next);
  };

  const formatCueList = (nextCues) => {
    const normalized = nextCues
      .map((cue, order) => ({
        startMs: Math.max(0, Math.round(Number(cue.startMs) || 0)),
        endMs: Math.max(0, Math.round(Number(cue.endMs) || 0)),
        text: String(cue.text || '').trim(),
        _order: order,
      }))
      .filter((cue) => cue.text && cue.endMs > cue.startMs)
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a._order - b._order)
      .map(({ startMs, endMs, text }) => ({ startMs, endMs, text }));

    const nextSrt = normalized.length > 0 ? cuesToSrt(normalized) : '';
    const nextVtt = nextSrt ? convertSrtToVtt(nextSrt) : '';
    return { nextSrt, nextVtt };
  };

  const commitCueList = (nextCues, undoLabel = '', undoGroup = null, partnerSync = null) => {
    if (!activeTrack) return;
    const { nextSrt, nextVtt } = formatCueList(nextCues);
    if (nextSrt === activeSrt) return;

    const nextTracks = tracks.map((t, i) => {
      if (i === safeIdx) {
        return { ...t, isOriginal: false, isAutoTranslate: false, srt: nextSrt, vtt: nextVtt };
      }
      if (partnerSync && t.srt) {
        const partnerCues = parseSrtCues(t.srt);
        const synced = syncPartnerCueTiming(
          partnerCues,
          partnerSync.prevCue,
          partnerSync.nextCue,
          partnerSync.durationMs
        );
        if (synced) {
          const formatted = formatCueList(synced);
          if (formatted.nextSrt !== t.srt) {
            return { ...t, isOriginal: false, isAutoTranslate: false, srt: formatted.nextSrt, vtt: formatted.nextVtt };
          }
        }
      }
      return t;
    });

    if (undoLabel) {
      const continuing = undoGroup && activeUndo?.group === undoGroup;
      setUndoSnapshot({
        trackKey: activeTrackKey,
        previousTracks: continuing ? activeUndo.previousTracks : tracks,
        afterTracks: nextTracks,
        previousSrt: continuing ? activeUndo.previousSrt : activeSrt,
        isOriginal: continuing ? activeUndo.isOriginal : activeTrack.isOriginal,
        isAutoTranslate: continuing ? activeUndo.isAutoTranslate : activeTrack.isAutoTranslate,
        afterSrt: nextSrt,
        label: undoLabel,
        group: undoGroup,
      });
    }
    onChangeTracks(nextTracks);
  };

  const deleteCueAt = (idx) => {
    if (!activeTrack || idx < 0 || idx >= parsedCues.length) return;
    const nextCues = parsedCues.filter((_, i) => i !== idx);
    commitCueList(nextCues, `ลบประโยค #${idx + 1}`);
  };

  const handleUndoTimeline = () => {
    if (!activeUndo || !activeTrack) return;
    setUndoSnapshot(null);
    if (activeUndo.previousTracks) {
      onChangeTracks(activeUndo.previousTracks);
      return;
    }
    const restoredSrt = activeUndo.previousSrt || '';
    const restoredVtt = restoredSrt ? convertSrtToVtt(restoredSrt) : '';
    updateTrackAt(safeIdx, {
      srt: restoredSrt, vtt: restoredVtt,
      isOriginal: activeUndo.isOriginal, isAutoTranslate: activeUndo.isAutoTranslate,
    });
  };

  const handleAddLanguageTrack = (langCode) => {
    const code = normalizeVideoLanguageCode(langCode);
    const langInfo = getVideoLanguage(code);
    if (!langInfo || langInfo.isNone) return;
    const existingIdx = tracks.findIndex((t) => normalizeVideoLanguageCode(t.lang) === code);
    if (existingIdx >= 0) {
      setSelectedIdx(existingIdx);
      return;
    }
    const baseTrack =
      tracks.find((t) => (t.isOriginal || ['original', 'orig'].includes(t.id)) && !t.isAutoTranslate && t.srt) ||
      tracks.find((t) => t.srt && /\(ต้นฉบับ\)/.test(t.label || '')) ||
      tracks.find((t) => t.srt);
    const firstBaseCue = baseTrack?.srt ? parseSrtCues(baseTrack.srt)[0] : null;
    const starterCue = firstBaseCue
      ? { startMs: firstBaseCue.startMs, endMs: firstBaseCue.endMs, text: 'ข้อความใหม่' }
      : { startMs: 1000, endMs: 4000, text: 'ข้อความใหม่' };
    const starterSrt = cuesToSrt([starterCue]);
    const hasTh = tracks.some((t) => t.id === 'th' || normalizeVideoLanguageCode(t.lang) === 'th');
    const newTrack = {
      id: code === 'th' && !hasTh ? 'th' : `sub_${code}_${Date.now().toString(36)}`,
      label: langInfo.shortLabel,
      lang: langInfo.code,
      srt: starterSrt,
      vtt: convertSrtToVtt(starterSrt),
    };
    const next = [...tracks, newTrack];
    onChangeTracks(next);
    setSelectedIdx(next.length - 1);
    setStatusNotice('');
  };

  const handleAddBlankTrack = () => {
    const nextNum = tracks.length + 1;
    const defaultIsTh = !tracks.some((t) => t.id === 'th' || t.lang === 'th');
    const newTrack = {
      id: defaultIsTh ? 'th' : `sub_${Date.now().toString(36)}`,
      label: defaultIsTh ? 'ไทย (กำหนดเอง)' : `แทร็ก ${nextNum}`,
      lang: defaultIsTh ? 'th' : 'en',
      srt: SAMPLE_SRT,
      vtt: convertSrtToVtt(SAMPLE_SRT),
    };
    const next = [...tracks, newTrack];
    onChangeTracks(next);
    setSelectedIdx(next.length - 1);
    setStatusNotice('');
  };

  const handleFileImport = async (file, mode = 'replace') => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext !== 'srt' && ext !== 'vtt') {
      setStatusNotice('รองรับเฉพาะไฟล์ .srt หรือ .vtt เท่านั้น');
      return;
    }

    const rawText = (await file.text()).replace(/^\uFEFF/, '');
    const cues = parseSrtCues(rawText);
    const normalizedSrt = cues.length > 0 ? cuesToSrt(cues) : rawText.replace(/^WEBVTT[^\n]*\n*/i, '').trim();
    const normalizedVtt = convertSrtToVtt(normalizedSrt);
    const baseLabel = file.name.replace(/\.[^/.]+$/, '').slice(0, 40) || 'ซับไตเติลอัปโหลด';

    if (mode === 'replace' && activeTrack) {
      updateTrackAt(safeIdx, {
        srt: normalizedSrt,
        vtt: normalizedVtt,
      });
      setStatusNotice(`นำเข้าไฟล์ "${file.name}" (${cues.length} ประโยค) ทับแทร็กปัจจุบันแล้ว — อย่าลืมกด "บันทึก"`);
    } else {
      const hasTh = tracks.some((t) => t.id === 'th' || t.lang === 'th');
      const newTrack = {
        id: hasTh ? `sub_${Date.now().toString(36)}` : 'th',
        label: hasTh ? baseLabel : 'ไทย (อัปโหลดเอง)',
        lang: hasTh ? 'und' : 'th',
        srt: normalizedSrt,
        vtt: normalizedVtt,
      };
      const next = [...tracks, newTrack];
      onChangeTracks(next);
      setSelectedIdx(next.length - 1);
      setStatusNotice(`เพิ่มแทร็กใหม่ "${newTrack.label}" (${cues.length} ประโยค) แล้ว — อย่าลืมกด "บันทึก"`);
    }
  };

  const handleFormatCues = () => {
    if (!activeTrack?.srt) return;
    const cues = parseSrtCues(activeTrack.srt);
    if (cues.length === 0) {
      setStatusNotice('ไม่พบรูปแบบเวลา --> ที่แปลงได้ กรุณาตรวจสอบรูปแบบ SRT');
      return;
    }
    const cleanSrt = cuesToSrt(cues);
    updateTrackAt(safeIdx, {
      srt: cleanSrt,
      vtt: convertSrtToVtt(cleanSrt),
    });
    setStatusNotice(`จัดเรียงเลขลำดับและ Timecode ใหม่เรียบร้อย (${cues.length} ประโยค)`);
  };

  const handleRemoveTrack = (index) => {
    const target = tracks[index];
    if (!target) return;
    if (target.srt?.trim() && !confirm(`ต้องการลบแทร็ก "${target.label}" ใช่หรือไม่?`)) {
      return;
    }
    const next = tracks.filter((_, i) => i !== index);
    onChangeTracks(next);
    setSelectedIdx(Math.max(0, Math.min(index, next.length - 1)));
    setStatusNotice('ลบแทร็กออกจากรายการแล้ว — กด "บันทึก" เพื่อยืนยันลงระบบ');
  };

  const isAiRunning =
    isDispatchingSubtitles ||
    audioStatus === 'extracting' ||
    ['extracting', 'processing'].includes(subtitleStatus);
  const hasSavedCheckpoint = Boolean(subtitleMeta?.hasCheckpoint);
  const totalChunks = Number(subtitleMeta?.totalChunks || 0);
  const nextChunkIndex =
    Number(subtitleMeta?.nextChunkIndex || 0) ||
    Math.min(totalChunks || 1, Number(subtitleMeta?.completedChunks || 0) + 1);
  const latestSubtitleLog = subtitleLogs[subtitleLogs.length - 1]?.message || workerDetail;
  const isLogsVisible =
    showLogsOverride !== null
      ? showLogsOverride
      : isAiRunning || ['failed', 'paused_quota', 'cancelled'].includes(subtitleStatus);
  const safeBaseName = (videoTitle || 'subtitles').replace(/[^a-zA-Z0-9ก-๙_-]/g, '_').slice(0, 50);

  useEffect(() => {
    if (isLogsVisible && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [subtitleLogs.length, isLogsVisible]);

  const currentSpokenCode = (() => {
    const code = normalizeVideoLanguageCode(sourceLanguage);
    const meta = getVideoLanguage(code);
    return meta && !meta.isNone ? meta.code : '';
  })();
  const pickedAiLangMeta = aiPicker?.lang ? getVideoLanguage(aiPicker.lang) : null;

  const handleDispatchSubtitleRun = async (resumeMode = 'resume', explicitLang = '') => {
    if (!onRegenerateSubtitles || isAiRunning) return;
    const chosenCode = normalizeVideoLanguageCode(explicitLang || currentSpokenCode);
    const chosenMeta = getVideoLanguage(chosenCode);
    if (!chosenMeta || chosenMeta.isNone) {
      setAiPicker({ lang: '', mode: resumeMode });
      return;
    }
    const languageChanged = Boolean(currentSpokenCode && chosenCode !== currentSpokenCode);
    if (hasSavedCheckpoint && (languageChanged || (explicitLang && resumeMode === 'fresh')) &&
        !confirm('การเริ่มใหม่จะแทนที่ Checkpoint เดิมและใช้โควตาใหม่ ต้องการดำเนินการต่อไหม')) return;
    const effectiveMode = languageChanged ? 'fresh' : resumeMode;
    setAiPicker(null);
    setShowLogsOverride(true);
    await onRegenerateSubtitles({
      sourceLanguage: chosenCode,
      resumeMode: effectiveMode,
    });
  };

  const formatLogClock = (ts) => {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleTimeString('th-TH', { hour12: false });
    } catch {
      return '';
    }
  };

  return (
    <div className={expanded ? studio.focus : 'space-y-6'}>
      <input
        ref={replaceInputRef}
        type="file"
        accept=".srt,.vtt"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          handleFileImport(f, 'replace');
        }}
      />
      <input
        ref={newTrackInputRef}
        type="file"
        accept=".srt,.vtt"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          handleFileImport(f, 'add');
        }}
      />

      {!expanded && subtitleStatus === 'ready' && subtitleMeta?.quality?.deferred?.length > 0 && (
        <details className="rounded-xl border border-amber-500/30 p-3 text-xs">
          <summary>ผลถอดเสียงไม่ครบ ควรทวน {subtitleMeta.quality.deferred.length} ช่วง</summary>
          {subtitleMeta.quality.deferred.map(({startMs,endMs,gain},i)=>(
            <p key={i}>{formatMsToSrtTimestamp(startMs)} – {formatMsToSrtTimestamp(endMs)} · +{gain} dB</p>
          ))}
        </details>
      )}
      {!expanded && subtitleStatus === 'ready' && subtitleMeta?.quality?.meaning && (
        <details className="rounded-xl border border-sky-500/30 p-3 text-xs">
          <summary className="cursor-pointer font-semibold">
            ตรวจความหมาย {subtitleMeta.quality.meaning.checked} คิว · ควรทวน {subtitleMeta.quality.meaning.count} คิว
          </summary>
          <p className="my-2">ต้นฉบับอาจถอดคลาดเคลื่อน {subtitleMeta.quality.meaning.source} คิว
            {' · '}คำแปลอาจคลาดเคลื่อน {subtitleMeta.quality.meaning.translation} คิว</p>
          {subtitleMeta.quality.meaning.providerRequests === 0 && <p className="mb-2">
            แก้ต้นฉบับ {subtitleMeta.quality.meaning.sourceEdits} คิว · แก้คำแปล {subtitleMeta.quality.meaning.translated} คิว · ไม่ใช้โควตา API เพิ่ม
          </p>}
          <ul className="max-h-44 overflow-y-auto">
            {subtitleMeta.quality.meaning.issues.map(({cue,startMs,original,meaning})=>(
              <li key={cue}>#{cue} · {formatMsToSrtTimestamp(startMs)} · {[...original,...meaning].map(reason=>({
                fragment:'อาจถอดคำไม่ครบ', particle:'ตรวจคำช่วย', boundary:'ตรวจรอยต่อประโยค',
                'split-word':'คำอาจแยกข้ามคิว', listen:'ฟังเสียงต้นฉบับซ้ำ', action:'อาจเพิ่มการกระทำ',
                question:'ตรวจประโยคคำถาม', negative:'ตรวจคำปฏิเสธ', speaker:'ตรวจผู้พูด',
                number:'ตรวจตัวเลข', term:'ตรวจศัพท์เฉพาะ', consistency:'คำเดิมแปลต่างกัน', fluency:'ทวนสำนวนภาษาพูด',
              })[reason] || reason).join(' · ')}</li>
            ))}
          </ul>
          {subtitleMeta.quality.meaning.count>100 && <p>แสดง 100 คิวแรก</p>}
        </details>
      )}
      {/* Track List & Actions */}
      {!expanded && subtitleStatus === 'ready' && subtitleMeta?.quality?.count > 0 && (
        <details className="rounded-xl border border-amber-500/30 p-3 text-xs">
          <summary className="cursor-pointer font-semibold">ผลตรวจซับล่าสุด · {subtitleMeta.quality.openTargets == null
            ? `ควรตรวจ ${subtitleMeta.quality.count} รายการ`
            : `ทวนเสียง ${subtitleMeta.quality.openTargets} จุด · ตรวจคิวอื่น ${subtitleMeta.quality.count-(subtitleMeta.quality.counts.activity||0)} รายการ`}</summary>
          <p className="mt-2">
            ช่วงเสียงที่ยังไม่มีซับ {subtitleMeta.quality.issues.filter(q=>q.kind==='activity').length} ช่วง
            {subtitleMeta.quality.openTargets != null && ` จาก ${subtitleMeta.quality.openTargets} จุดเดิม`}
            {' · '}เวลาอ่านสั้น {subtitleMeta.quality.issues.filter(q=>q.kind==='speed').length} คิว
            {' · '}อื่น ๆ {subtitleMeta.quality.issues.filter(q=>!['activity','speed'].includes(q.kind)).length} รายการ
          </p>
          {subtitleMeta.quality.offline && <p className="mt-2">ตรวจออฟไลน์ {subtitleMeta.quality.offline.checked} รายการ
            {' · '}เพิ่ม {subtitleMeta.quality.offline.added} คิว · ปรับเวลา {subtitleMeta.quality.offline.retimed} คิว · ไม่ใช้โควตา API เพิ่ม</p>}
          {subtitleMeta.quality.offline && <p>เวลาที่พบสัญญาณเสียงและยังต้องทวน
            {' '}{(subtitleMeta.quality.offline.signalBeforeMs/1000).toFixed(1)} → {(subtitleMeta.quality.offline.signalAfterMs/1000).toFixed(1)} วินาที</p>}
          <p className="my-2">ช่วงที่มีเสียงอาจไม่มีบทพูด ระบบจึงเว้นไว้เมื่อยืนยันคำพูดไม่ได้</p>
          <ul className="max-h-40 overflow-y-auto">
            {subtitleMeta.quality.issues.map(({ kind, startMs, endMs, target, sound }, i) => (
              <li key={i}>
                {target && `#${target} · `}
                {formatMsToSrtTimestamp(startMs)} – {formatMsToSrtTimestamp(endMs)} ·{' '}
                {({
                  activity: 'มีเสียงแต่ยังไม่มีซับ', split: 'คำแปลอาจถูกแบ่งข้ามคิว',
                  timing: 'เวลาอาจไม่ตรงเสียง', speed: 'เวลาแสดงซับอาจสั้นเกินไป',
                  language: 'มีภาษาอื่นปนในซับไทย', lost: 'ซับเดิมขาดช่วงในรอบใหม่',
                })[kind] || 'อาจถอดคำไม่ครบ'}
                {sound && ' · '+({speech:'คล้ายคำพูด',interjection:'คล้ายคำอุทาน',breath:'คล้ายเสียงหายใจ',sound:'เสียงประกอบ',unknown:'ยังไม่ชัดเจน'}[sound] || 'ยังไม่ชัดเจน')}
              </li>
            ))}
          </ul>
          {subtitleMeta.quality.count > 100 && <p>แสดง 100 จุดแรก</p>}
        </details>
      )}
      <section className="bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#212529] dark:text-[#F1F1F1] flex items-center gap-2">
              <Captions className="w-4 h-4 text-[#FF7A00]" />
              <span>คำบรรยายของวิดีโอ ({tracks.length} แทร็ก)</span>
            </h3>
            <p className="text-[11px] text-[#6C655D] dark:text-[#9A9A9A] mt-0.5">
              แก้ไขข้อความซับไตเติล ปรับเวลา นำเข้าหรือส่งออกไฟล์ .SRT / .VTT ได้โดยตรง
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onRegenerateSubtitles && !isAiRunning && !['paused_quota', 'failed', 'cancelled'].includes(subtitleStatus) && (
              <button
                type="button"
                aria-expanded={Boolean(aiPicker)}
                onClick={() => {
                  if (aiPicker) {
                    setAiPicker(null);
                    return;
                  }
                  handleDispatchSubtitleRun('resume');
                }}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                  aiPicker
                    ? 'bg-[#FF7A00] border-[#FF7A00] text-white'
                    : 'bg-[#FF7A00]/10 hover:bg-[#FF7A00]/18 border-[#FF7A00]/30 text-[#FF7A00]'
                }`}
              >
                {isAiRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>
                  {isAiRunning
                    ? 'กำลังทำซับ...'
                    : hasSavedCheckpoint && totalChunks > 0 && Number(subtitleMeta?.completedChunks || 0) < totalChunks
                      ? `ทำซับต่อ (ช่วง ${nextChunkIndex}/${totalChunks})`
                      : hasSavedCheckpoint
                        ? 'ทำซับต่อจาก Checkpoint'
                        : 'ทำซับใหม่ด้วย AI'}
                </span>
              </button>
            )}
            {subtitleLogs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowLogsOverride((prev) => (prev === null ? !isLogsVisible : !prev))}
                className="px-3 py-1.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-xs font-semibold text-[#6C655D] dark:text-[#CCCCCC] inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-[#FF7A00]" />
                <span>Log ({subtitleLogs.length})</span>
                {isLogsVisible ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => newTrackInputRef.current?.click()}
              className="px-3 py-1.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#FF7A00]" />
              <span>นำเข้าเป็นแทร็กใหม่</span>
            </button>
            <button
              type="button"
              onClick={handleAddBlankTrack}
              className="px-3 py-1.5 rounded-xl brand-action text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>เพิ่มแทร็กใหม่</span>
            </button>
          </div>
        </div>

        {/* Pre-dispatch Spoken Language Picker for AI Transcription */}
        {aiPicker && !isAiRunning && (
          <div className="rounded-xl border border-[#FF7A00]/40 bg-[#FFF8F0] dark:bg-[#1E1914] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#212529] dark:text-[#F1F1F1]">
                <Languages className="w-4 h-4 text-[#FF7A00]" />
                <span>เลือกภาษาเสียงพูดต้นฉบับก่อนส่งให้ AI ถอดเสียง</span>
              </div>
              {!currentSpokenCode && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                  ยังไม่ได้ตั้งค่าภาษาต้นฉบับ
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SPOKEN_QUICK_PICKS.map((lang) => {
                const selected = aiPicker.lang === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setAiPicker((prev) => (prev ? { ...prev, lang: lang.code } : prev))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                      selected
                        ? 'bg-brand-deep border-brand-deep text-on-brand shadow-2xs'
                        : 'bg-white dark:bg-[#181818] border-[#EFECE6] dark:border-white/10 text-[#212529] dark:text-[#E4E4E7] hover:border-[#FF7A00]/60 hover:text-[#FF7A00]'
                    }`}
                  >
                    {lang.shortLabel}
                  </button>
                );
              })}
            </div>

            <Select
              options={SPOKEN_SELECT_OPTIONS}
              value={aiPicker.lang}
              onChange={(code) => setAiPicker((prev) => (prev ? { ...prev, lang: code } : prev))}
              placeholder="เลือกภาษาเสียงพูดของวิดีโอ..."
              className="w-full"
            />

            <p className="text-[11px] text-[#6C655D] dark:text-[#AAAAAA] leading-relaxed">
              {pickedAiLangMeta?.isThai
                ? 'ระบบจะถอดเสียงเป็นซับไทยโดยตรง ไม่แปลซ้ำ และบันทึกภาษาต้นฉบับไว้กับวิดีโอนี้'
                : pickedAiLangMeta
                  ? `ระบบจะถอดซับต้นฉบับเป็นภาษา${pickedAiLangMeta.shortLabel}ตรงตามเสียง แล้วแปลเป็นไทยอัตโนมัติ`
                  : 'กรุณาเลือกภาษาที่พูดหรือร้องจริงในวิดีโอ เพื่อไม่ให้ AI เดาภาษาผิด'}
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAiPicker(null)}
                className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#181818] border border-[#E5E0D8] dark:border-white/15 text-xs font-semibold text-[#5C544B] dark:text-[#B0B0B0] hover:bg-[#F4F0E8] dark:hover:bg-[#222222] transition cursor-pointer"
              >
                ยกเลิก
              </button>
              {hasSavedCheckpoint && aiPicker.lang && aiPicker.lang === currentSpokenCode && (
                <button
                  type="button"
                  onClick={() => handleDispatchSubtitleRun('fresh', aiPicker.lang)}
                  className="px-3 py-1.5 rounded-lg bg-[#F4F0E8] dark:bg-[#242424] hover:bg-[#EFECE6] dark:hover:bg-[#2e2e2e] border border-[#E5E0D8] dark:border-white/15 text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] transition cursor-pointer"
                >
                  เริ่มถอดเสียงใหม่ทั้งหมด
                </button>
              )}
              <button
                type="button"
                disabled={!pickedAiLangMeta}
                onClick={() => handleDispatchSubtitleRun(aiPicker.mode, aiPicker.lang)}
                className="px-3.5 py-1.5 rounded-lg brand-action text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {hasSavedCheckpoint && aiPicker.lang === currentSpokenCode && aiPicker.mode !== 'fresh'
                    ? 'ทำซับต่อจาก Checkpoint'
                    : 'เริ่มถอดเสียงด้วย AI'}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* AI Subtitle Status, Quota Pause & Recovery Card */}
        <SubtitleGenerationCard
          subtitleStatus={subtitleStatus}
          audioStatus={audioStatus}
          subtitleMeta={subtitleMeta}
          cancelUrl={videoId ? `/api/videos/${videoId}/cancel-subtitles` : undefined}
          workerDetail={latestSubtitleLog}
          isDispatching={isDispatchingSubtitles}
          onResume={onRegenerateSubtitles ? () => handleDispatchSubtitleRun('resume') : null}
          onRestartFresh={onRegenerateSubtitles ? () => handleDispatchSubtitleRun('fresh') : null}
        />

        {/* Live Subtitle Worker Log Console */}
        {isLogsVisible && (isAiRunning || subtitleLogs.length > 0) && (
          <div className="rounded-xl border border-[#EFECE6] dark:border-white/10 bg-[#141416] text-zinc-200 overflow-hidden">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 bg-[#1B1B1F]">
              <div className="flex items-center gap-2 text-[11px] font-semibold text-zinc-300">
                <Terminal className="w-3.5 h-3.5 text-[#FF7A00]" />
                <span>Log การถอดเสียงและสร้างซับไตเติล</span>
                {isAiRunning && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#FF7A00]/20 text-[#FF9E40] text-[10px]">
                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    กำลังทำงาน
                  </span>
                )}
                {!isAiRunning && subtitleStatus === 'paused_quota' && (
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 text-[10px]">
                    พักรอโควตา
                  </span>
                )}
                {!isAiRunning && subtitleStatus === 'failed' && (
                  <span className="px-1.5 py-0.5 rounded-md bg-rose-500/20 text-rose-400 text-[10px]">
                    ล้มเหลว
                  </span>
                )}
                {!isAiRunning && subtitleStatus === 'cancelled' && (
                  <span className="px-1.5 py-0.5 rounded-md bg-zinc-500/25 text-zinc-300 text-[10px]">
                    ถูกยกเลิก
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowLogsOverride(false)}
                className="text-[11px] text-zinc-400 hover:text-white transition cursor-pointer"
              >
                ซ่อน
              </button>
            </div>
            <div
              ref={logBoxRef}
              className="max-h-56 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed space-y-1"
            >
              {subtitleLogs.length === 0 ? (
                <div className="text-zinc-500">⏳ กำลังรอ Log จาก GitHub Actions Worker...</div>
              ) : (
                subtitleLogs.map((entry, idx) => {
                  const lvl = String(entry?.level || 'info').toLowerCase();
                  const colorClass =
                    lvl === 'error'
                      ? 'text-rose-400'
                      : lvl === 'warn'
                        ? 'text-amber-300'
                        : lvl === 'success'
                          ? 'text-emerald-400'
                          : 'text-zinc-300';
                  const clock = formatLogClock(entry?.ts || entry?.time || entry?.createdAt);
                  return (
                    <div key={`${entry?.ts || idx}-${idx}`} className="flex items-start gap-2 break-words">
                      {clock && <span className="text-zinc-500 shrink-0 select-none">[{clock}]</span>}
                      <span className={colorClass}>{entry?.message || ''}</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Track Pills */}
        {tracks.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {tracks.map((track, idx) => {
              const isSelected = idx === safeIdx;
              const cueCount = trackCueCounts[idx];
              return (
                <button
                  key={`${track.id}-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer inline-flex items-center gap-2 ${
                    isSelected
                      ? 'bg-[#FF7A00]/12 border-[#FF7A00] text-[#FF7A00]'
                      : 'bg-[#F4F0E8] dark:bg-[#222222] border-[#EFECE6] dark:border-white/10 text-[#6C655D] dark:text-[#CCCCCC] hover:border-[#D5CFC5] dark:hover:border-white/25'
                  }`}
                >
                  <span>
                    {idx + 1}. {track.label || track.lang || 'แทร็ก'}
                  </span>
                  <span className="text-[10px] font-mono opacity-80">({cueCount})</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[#DFD9CE] dark:border-white/15 bg-[#F4F0E8]/50 dark:bg-[#222222]/40 p-8 text-center space-y-2.5">
            <Captions className="w-8 h-8 text-[#8C857B] dark:text-[#71717A] mx-auto stroke-[1.5]" />
            <div className="text-sm font-semibold text-[#212529] dark:text-[#F1F1F1]">
              วิดีโอนี้ยังไม่มีแทร็กคำบรรยาย
            </div>
            <p className="text-xs text-[#6C655D] dark:text-[#9A9A9A] max-w-md mx-auto">
              กด &ldquo;นำเข้าเป็นแทร็กใหม่&rdquo; เพื่ออัปโหลดไฟล์ .SRT / .VTT
            </p>
          </div>
        )}

        {statusNotice && (
          <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#FF7A00]" />
            <span>{statusNotice}</span>
          </div>
        )}

        {/* Active Track Editor */}
        {activeTrack && (
          <div className={expanded ? studio.form : 'pt-2 border-t border-[#EFECE6] dark:border-white/10 space-y-4'}>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2 space-y-1">
                <label className="text-[11px] font-semibold text-[#6C655D] dark:text-[#AAAAAA] block">
                  ชื่อแทร็กที่แสดงในตัวเล่น (Label)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={activeTrack.label || ''}
                  onChange={(e) => updateTrackAt(safeIdx, { label: e.target.value })}
                  placeholder="เช่น ไทย, English, จีนกลาง (ต้นฉบับ)"
                  className="w-full px-3 py-2 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 focus:border-[#FF7A00] text-xs sm:text-sm text-[#212529] dark:text-[#F1F1F1] outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-[#6C655D] dark:text-[#AAAAAA] block">
                  รหัสภาษา (Lang)
                </label>
                <input
                  type="text"
                  maxLength={12}
                  value={activeTrack.lang || ''}
                  onChange={(e) => updateTrackAt(safeIdx, { lang: e.target.value.toLowerCase() })}
                  placeholder="th / en / zh / ja"
                  className="w-full px-3 py-2 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 focus:border-[#FF7A00] text-xs sm:text-sm font-mono text-[#212529] dark:text-[#F1F1F1] outline-none"
                />
              </div>
            </div>

            {/* Editor Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => setExpanded(true)}
                className="px-3.5 py-2 rounded-xl brand-action text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer shadow-xs"
              >
                <AudioLines className="w-4 h-4" />
                <span>ตัดซับเต็มจอ</span>
                <span className="px-1.5 py-0.5 rounded-md bg-black/20 text-[10px] font-mono">
                  {parsedCues.length}
                </span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => replaceInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-lg bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-[11px] font-semibold text-[#212529] dark:text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer transition"
                >
                  <Upload className="w-3 h-3" />
                  <span>นำเข้าทับแทร็กนี้</span>
                </button>

                <button
                  type="button"
                  onClick={handleFormatCues}
                  className="px-2.5 py-1.5 rounded-lg bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-[11px] font-semibold text-[#212529] dark:text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer transition"
                >
                  <Wand2 className="w-3 h-3 text-[#FF7A00]" />
                  <span>จัด Timecode</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(`${safeBaseName}_${activeTrack.id || 'sub'}.srt`, activeTrack.srt || '')
                  }
                  disabled={!activeTrack.srt}
                  className="px-2.5 py-1.5 rounded-lg bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-[11px] font-semibold text-[#212529] dark:text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-40"
                >
                  <Download className="w-3 h-3" />
                  <span>.SRT</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(
                      `${safeBaseName}_${activeTrack.id || 'sub'}.vtt`,
                      convertSrtToVtt(activeTrack.srt || ''),
                      'text/vtt;charset=utf-8'
                    )
                  }
                  disabled={!activeTrack.srt}
                  className="px-2.5 py-1.5 rounded-lg bg-[#F4F0E8] dark:bg-[#222222] hover:bg-[#EFECE6] dark:hover:bg-[#2c2c2c] border border-[#EFECE6] dark:border-white/10 text-[11px] font-semibold text-[#212529] dark:text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-40"
                >
                  <Download className="w-3 h-3" />
                  <span>.VTT</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleRemoveTrack(safeIdx)}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 text-[11px] font-semibold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1 cursor-pointer transition"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>ลบแทร็ก</span>
                </button>
              </div>
            </div>

            <div className={expanded ? studio.contents : 'space-y-1.5'}>
              {expanded ? (
                <SubtitleWorkspace
                  videoId={videoId}
                  videoTitle={videoTitle}
                  workspace={workspace}
                  tracks={tracks}
                  trackIndex={safeIdx}
                  onTrackChange={setSelectedIdx}
                  cues={parsedCues}
                  filteredCues={filteredCues}
                  search={timelineSearch}
                  onSearch={setTimelineSearch}
                  onUndo={activeUndo ? handleUndoTimeline : null}
                  onInsert={cue => commitCueList([...parsedCues, cue], 'แทรกซับใหม่')}
                  onDelete={deleteCueAt}
                  onAddLanguage={handleAddLanguageTrack}
                  onEdit={(index, cue, group, syncTiming = false) => {
                    const prevCue = parsedCues[index];
                    const next = parsedCues.slice();
                    next[index] = cue;
                    const timingChanged = prevCue && (prevCue.startMs !== cue.startMs || prevCue.endMs !== cue.endMs);
                    commitCueList(
                      next,
                      `แก้ไขประโยค #${index + 1}`,
                      group,
                      syncTiming && timingChanged ? { prevCue, nextCue: cue, durationMs: workspace.durationMs || Infinity } : null
                    );
                  }}
                />
              ) : (
                <>
                  <textarea
                    rows={15}
                    value={activeTrack.srt || ''}
                    onChange={(e) =>
                      updateTrackAt(safeIdx, {
                        srt: e.target.value,
                        vtt: convertSrtToVtt(e.target.value),
                      })
                    }
                    spellCheck={false}
                    placeholder={`1\n00:00:01,000 --> 00:00:04,500\nข้อความซับไตเติล`}
                    className="w-full px-3.5 py-3 rounded-xl bg-[#F4F0E8] dark:bg-[#121212] border border-[#EFECE6] dark:border-white/10 focus:bg-white dark:focus:bg-[#141414] focus:border-[#FF7A00] text-xs sm:text-[13px] font-mono leading-relaxed text-[#212529] dark:text-[#E4E4E7] outline-none transition resize-y"
                  />
                  <div className="flex items-center justify-between text-[11px] text-[#8C857B] dark:text-[#9A9A9A]">
                    <span>แก้ไขข้อความ .SRT โดยตรง หรือกด &quot;ตัดซับเต็มจอ&quot; เพื่อจัดเวลาบนคลื่นเสียง</span>
                    <span className="font-mono">
                      ตรวจพบ {parsedCues.length} ประโยค
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
