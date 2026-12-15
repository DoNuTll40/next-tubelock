'use client';

import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Captions, ChevronLeft, ChevronRight, Minimize2, Plus, Save, Search, Trash2, Undo2 } from 'lucide-react';
import Select from '@/components/ui/Select';
import { formatMsToSrtTimestamp as timestamp, parseSrtCues, parseSrtTimestampToMs } from '@/lib/subtitleUtils';
import { pickComparisonTrack, trimBounds } from '@/lib/subtitleTimeline.mjs';
import { VIDEO_LANGUAGES, normalizeVideoLanguageCode } from '@/lib/videoLanguages';
import SubtitleWaveform from './SubtitleWaveform';
import SubtitleInsert from './SubtitleInsert';
import SubtitleSplitter from './SubtitleSplitter';
import styles from './SubtitleWorkspace.module.css';

const desktop = '(min-width: 80rem)';
const hasSidebar = () => window.matchMedia(desktop).matches;
function subscribeLayout(update) {
  const media = window.matchMedia(desktop);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}

function useExpandedEditor(closeRef, expanded, setExpanded) {
  useLayoutEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement;
    const dialog = closeRef.current.closest('[role="dialog"]');
    const hidden = [];
    // Keep the existing player mounted in the grid while making the rest of Studio inert.
    for (let node = dialog; node && node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          hidden.push(sibling);
        }
      }
    }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.focus({ preventScroll: true });
    function onKey(event) {
      if (event.target.closest?.('dialog')) return;
      if (event.key === 'Escape' && !event.defaultPrevented && !document.fullscreenElement) {
        event.preventDefault();
        setExpanded(false);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      for (const el of hidden) el.inert = false;
      previous?.focus({ preventScroll: true });
    };
  }, [closeRef, expanded, setExpanded]);
}

const PAGE_SIZE = 50;

const CueRows = memo(function CueRows({ items, current, selected, onSelect }) {
  if (!items.length) return <p>ไม่พบประโยค</p>;
  return items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(({ cue, idx }) => (
    <button type="button" key={idx} aria-current={idx === selected} onClick={() => onSelect(idx)}>
      <span>#{idx + 1}</span>
      <time>{timestamp(cue.startMs)} → {timestamp(cue.endMs)}</time>
      <span>{cue.text}</span>
    </button>
  ));
});

function CueList({ items, selected, search, onSearch, onSelect, onUndo, expanded, children }) {
  const list = useRef(null);
  const [page, setPage] = useState(0);
  const [follow, setFollow] = useState({ search: '', selected: -1 });
  const last = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  if (follow.selected !== selected || follow.search !== search) {
    const found = items.findIndex(({ idx }) => idx === selected);
    setPage(found < 0 ? 0 : Math.floor(found / PAGE_SIZE));
    setFollow({ search, selected });
  }
  useLayoutEffect(() => {
    const box = list.current;
    const row = box.querySelector('[aria-current="true"]');
    if (!row) {
      box.scrollTop = 0;
    } else if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
    }
  }, [selected, current, search, expanded]);

  return (
    <div className={styles.list}>
      <div className={styles.search}>
        <label className={styles.searchField}>
          <Search size={15}/>
          <input type="search" aria-label="ค้นหาประโยค" placeholder="ค้นหาข้อความ เวลา หรือ #ลำดับ" value={search} onChange={e => onSearch(e.target.value)} />
        </label>
        {children}
        {!expanded && <button type="button" disabled={!onUndo} className={styles.tool} aria-label="เลิกทำ" onClick={onUndo}><Undo2 size={15}/></button>}
        {last > 0 && <>
          <button type="button" className={styles.tool} aria-label="หน้าก่อนหน้า" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={14}/></button>
          <span>{current + 1}/{last + 1}</span>
          <button type="button" className={styles.tool} aria-label="หน้าถัดไป" disabled={current === last} onClick={() => setPage(current + 1)}><ChevronRight size={14}/></button>
        </>}
      </div>
      <div className={styles.rows} ref={list}>
        <CueRows items={items} current={current} selected={selected} onSelect={onSelect} />
      </div>
    </div>
  );
}

const Inspector = memo(function Inspector({ cues, index, durationMs, track, other, translation, autoSelectText, onAutoSelectDone, onEdit, onDelete, onFocusChange }) {
  const cue = cues[index];
  const textRef = useRef(null);
  const [draft, setDraft] = useState(null);
  const [notice, setNotice] = useState('');
  const [group, setGroup] = useState(null);
  useLayoutEffect(() => () => onFocusChange(false), [onFocusChange]);
  useEffect(() => {
    if (!autoSelectText || !textRef.current) return;
    textRef.current.focus({ preventScroll: true });
    textRef.current.select();
    onAutoSelectDone?.();
  }, [autoSelectText, onAutoSelectDone]);

  function change(field, value) {
    setDraft({ field, value });
    setNotice('');
    if (field === 'text') {
      if (value.trim() && value.trim() !== cue.text) onEdit(index, { ...cue, text: value.trim() }, group);
      return;
    }
    const ms = /^\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{3}$/.test(value) ? parseSrtTimestampToMs(value) : null;
    const bounds = trimBounds(cues, index, field, durationMs || Infinity);
    if (ms === null) {
      setNotice('ระบุเวลาเป็น HH:MM:SS,mmm');
    } else if (!bounds || ms < bounds.min || ms > bounds.max) {
      setNotice('เวลาต้องอยู่ในคลิป ยาวอย่างน้อย 0.2 วินาที และไม่ทับประโยคข้างเคียง');
    } else if (ms !== cue[field]) {
      onEdit(index, { ...cue, [field]: ms }, group);
    }
  }

  const fieldProps = field => ({
    value: draft?.field === field ? draft.value : field === 'text' ? cue.text : timestamp(cue[field]),
    onFocus: () => {
      setGroup(Symbol());
      onFocusChange(true);
      setNotice('');
    },
    onChange: e => change(field, e.target.value),
    onBlur: () => {
      setDraft(null);
      onFocusChange(false);
      if (field === 'text' && draft && !draft.value.trim()) setNotice('คงข้อความเดิมไว้เพราะซับว่าง');
      else if (notice) setNotice('คงเวลาล่าสุดไว้ · ' + notice);
    },
    onKeyDown: e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && (field !== 'text' || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.currentTarget.blur();
      }
    },
    spellCheck: false,
  });

  return (
    <div className={styles.inspector}>
      <div className={styles.caption}>
        <strong>ประโยค #{index + 1}</strong>
        <div className={styles.captionActions}>
          <span>{((cue.endMs - cue.startMs) / 1000).toFixed(2)} วินาที</span>
          {onDelete && (
            <button
              type="button"
              className={styles.deleteBtn}
              onClick={() => onDelete(index)}
              title="ลบประโยคนี้ (Delete)"
              aria-label={`ลบประโยค #${index + 1}`}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>ลบ</span>
            </button>
          )}
        </div>
      </div>
      <div className={styles.times}>
        <label>เริ่ม<input {...fieldProps('startMs')} aria-label="เวลาเริ่ม" /></label>
        <label>สิ้นสุด<input {...fieldProps('endMs')} aria-label="เวลาสิ้นสุด" /></label>
      </div>
      {notice && <p role="alert">{notice}</p>}
      <div className={styles.words}>
        <label>{track.label || track.lang}<textarea ref={textRef} rows={2} {...fieldProps('text')} aria-label="ข้อความคำบรรยาย" /></label>
        {other && <div><span>{other.label || other.lang}</span><p>{translation || 'ไม่มีซับตรงช่วงนี้'}</p></div>}
      </div>
    </div>
  );
});

function cueAt(cues, ms) {
  return cues.findIndex(cue => cue.startMs <= ms && ms < cue.endMs);
}

export default function SubtitleWorkspace({
  videoId, videoTitle, workspace, tracks, trackIndex, onTrackChange, cues,
  filteredCues, search, onSearch, onUndo, onEdit, onInsert, onDelete, onAddLanguage,
}) {
  const { expanded, setExpanded, playerRef, timelineListener: listenerRef, inspectorSlot, onSave, isDirty, isSaving, saveFeedback } = workspace;
  const closeRef = useRef(null);
  const editing = useRef(false);
  const setEditing = useCallback(value => { editing.current = value; }, []);
  const [loop, setLoop] = useState(false);
  const [compare, setCompare] = useState(false);
  const [syncTracks, setSyncTracks] = useState(true);
  const [seekId, setSeekId] = useState(0);
  const [insertFocus, setInsertFocus] = useState({ token: 0, key: '' });
  const clearInsertFocus = useCallback(() => setInsertFocus(prev => (prev.key ? { ...prev, key: '' } : prev)), []);
  const [volume, setVolume] = useState(0.8);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedTrack, setSelectedTrack] = useState(trackIndex);
  const [preferredSecondary, setPreferredSecondary] = useState(-1);
  const [playback, setPlayback] = useState(() => ({
    currentMs: cues[0]?.startMs || 0, isPlaying: false, isLoading: false, durationMs: 0,
  }));
  const { currentMs, isPlaying, isLoading } = playback;
  const durationMs = playback.durationMs || workspace.durationMs;
  // Both sets of track tabs follow the same time, even if translations split a cue.
  if (selectedTrack !== trackIndex) {
    if (selectedTrack > 0 && selectedTrack < tracks.length) setPreferredSecondary(selectedTrack);
    const active = cueAt(cues, currentMs);
    const after = cues.findIndex(item => item.startMs > currentMs);
    setSelectedIndex(active >= 0 ? active : after >= 0 ? after : Math.max(0, cues.length - 1));
    setSelectedTrack(trackIndex);
  }
  const selected = Math.min(selectedIndex, cues.length - 1);
  const cue = cues[selected];
  const track = tracks[trackIndex];
  const other = useMemo(
    () => pickComparisonTrack(tracks, trackIndex, preferredSecondary),
    [tracks, trackIndex, preferredSecondary]
  );
  const addableLanguages = useMemo(() => {
    const existing = new Set(tracks.map(item => normalizeVideoLanguageCode(item.lang)).filter(Boolean));
    return VIDEO_LANGUAGES
      .filter(lang => !lang.isNone && !existing.has(lang.code))
      .map(lang => ({ value: lang.code, label: lang.label }));
  }, [tracks]);
  const comparison = useMemo(() => parseSrtCues(other?.srt || ''), [other?.srt]);
  const translation = useMemo(() => cue && comparison.filter(item =>
    item.startMs < cue.endMs && item.endMs > cue.startMs).map(item => item.text).join('\n'), [cue, comparison]);
  const sidebar = useSyncExternalStore(subscribeLayout, hasSidebar, () => false);
  useExpandedEditor(closeRef, expanded, setExpanded);

  const report = useEffectEvent(sample => {
    if (Number.isFinite(sample.volume)) setVolume(sample.muted ? 0 : sample.volume);
    const ended = isPlaying && !sample.isPlaying && sample.durationMs > 0 && sample.currentMs >= sample.durationMs;
    if (loop && cue && (sample.isPlaying || ended) && sample.currentMs >= cue.endMs) {
      playerRef.current?.seek(cue.startMs, true);
      return;
    }
    setPlayback(sample);
    if (!editing.current && !loop && !sample.isLoading) {
      const index = cueAt(cues, sample.currentMs);
      if (index >= 0) setSelectedIndex(index);
    }
  });
  useLayoutEffect(() => {
    listenerRef.current = sample => report(sample);
    playerRef.current?.sync();
    return () => { listenerRef.current = null; };
  }, [listenerRef, playerRef]);

  const prepareMonitor = useEffectEvent(() => playerRef.current?.prepare(currentMs));
  useEffect(() => {
    if (expanded) prepareMonitor();
  }, [expanded]);

  const seek = useCallback((ms, play = isPlaying) => {
    setSeekId(id => id + 1);
    setPlayback(prev => ({ ...prev, currentMs: ms }));
    playerRef.current?.seek(ms, play);
  }, [isPlaying, playerRef]);

  const select = useCallback(index => {
    if (!cues[index]) return;
    setSelectedIndex(index);
    seek(cues[index].startMs);
  }, [cues, seek]);

  function insert(cue) {
    // commitCueList sorts by time, including imported tracks with unsorted rows.
    const index = cues.filter(
      item => item.startMs < cue.startMs || (item.startMs === cue.startMs && item.endMs < cue.endMs)
    ).length;
    onInsert(cue);
    onSearch('');
    setSelectedIndex(index);
    setLoop(false);
    setInsertFocus(prev => ({ token: prev.token + 1, key: trackIndex + '-' + index }));
    seek(cue.startMs, false);
  }

  const remove = useCallback(index => {
    if (!onDelete || index < 0 || index >= cues.length) return;
    onDelete(index);
    setLoop(false);
    setSelectedIndex(Math.max(0, Math.min(index, cues.length - 2)));
  }, [cues.length, onDelete]);

  const handleEdit = useCallback((index, nextCue, group) => {
    onEdit(index, nextCue, group, syncTracks);
  }, [onEdit, syncTracks]);

  const togglePlay = useCallback(() => {
    if (isPlaying) playerRef.current?.pause();
    else if (loop && cue && (currentMs < cue.startMs || currentMs >= cue.endMs)) seek(cue.startMs, true);
    else seek(durationMs && currentMs >= durationMs ? 0 : currentMs, true);
  }, [isPlaying, playerRef, loop, cue, currentMs, durationMs, seek]);

  const inspector = cue && (
    <Inspector
      key={trackIndex + '-' + selected}
      cues={cues}
      index={selected}
      durationMs={durationMs}
      track={track}
      other={other}
      translation={translation}
      autoSelectText={insertFocus.key === trackIndex + '-' + selected ? insertFocus.token : 0}
      onAutoSelectDone={clearInsertFocus}
      onFocusChange={setEditing}
      onEdit={handleEdit}
      onDelete={onDelete ? remove : undefined}
    />
  );

  return (
    <>
      {expanded && (
        <div className={styles.header} data-studio-header>
          <Captions size={18}/>
          <strong>ตัดซับเต็มจอ</strong>
          <span className={styles.title}>#{videoId} · {videoTitle}</span>
          <span role="status" data-error={saveFeedback.type === 'error'}>
            {saveFeedback.text || (isDirty && 'ยังไม่บันทึก')}
          </span>
          <button type="button" className={styles.tool} onClick={onUndo} disabled={!onUndo} aria-label="เลิกทำ"><Undo2 size={16}/></button>
          <button type="button" className={styles.tool} onClick={onSave} disabled={!isDirty || isSaving} data-save>
            <Save size={15}/>{isSaving ? 'กำลังบันทึก…' : 'บันทึก'}
          </button>
          <button type="button" className={styles.tool} ref={closeRef} aria-label="ออกจากเต็มจอ" title="ออกจากเต็มจอ (Esc)" onClick={() => setExpanded(false)}>
            <Minimize2 size={16}/>
          </button>
        </div>
      )}
      {expanded && <SubtitleSplitter kind="columns" className={styles.columns} />}
      {expanded && <SubtitleSplitter kind="timeline" className={styles.timelineDivider} />}
      <div className={styles.board} data-studio-board>
        <SubtitleWaveform
          videoId={videoId} durationMs={durationMs} cues={cues} comparisonCues={comparison}
          trackLabel={track.label || track.lang} comparisonLabel={other?.label || other?.lang}
          selectedIndex={selected} currentMs={currentMs} isPlaying={isPlaying} isLoading={isLoading}
          seekId={seekId} volume={volume}
          quality={workspace.previewQuality}
          onQualityChange={index => playerRef.current?.setQuality(index)}
          onVolumeChange={level => {
            setVolume(level);
            playerRef.current?.setVolume(level);
          }}
          expanded={expanded} loop={loop} onTogglePlay={togglePlay}
          compare={compare} onToggleCompare={() => setCompare(prev => !prev)}
          syncTracks={syncTracks} onToggleSyncTracks={() => setSyncTracks(prev => !prev)}
          onToggleLoop={() => {
            if (!loop && cue && (currentMs < cue.startMs || currentMs >= cue.endMs)) seek(cue.startMs);
            setLoop(!loop);
          }}
          onSeek={(ms, play) => {
            const index = cueAt(cues, ms);
            if (index >= 0) setSelectedIndex(index);
            else setLoop(false);
            seek(ms, play);
          }}
          onSelect={select}
          onDelete={onDelete ? () => remove(selected) : undefined}
          onTrim={(index, startMs, endMs) => {
            const nextIndex = cues.filter(
              (item, i) => i !== index && (item.startMs < startMs || (item.startMs === startMs && item.endMs < endMs))
            ).length;
            setSelectedIndex(nextIndex);
            onEdit(index, { ...cues[index], startMs, endMs }, null, syncTracks);
            seek(startMs, false);
          }}
        />
      </div>
      <div className={styles.panel} data-studio-panel>
        {expanded && (
          <div className={styles.tracks} data-studio-tracks>
            {tracks.map((item, i) => (
              <button type="button" key={i} aria-pressed={i === trackIndex} className={styles.tool} onClick={() => onTrackChange(i)}>
                {i + 1}. {item.label || item.lang || 'แทร็ก'}
              </button>
            ))}
            {onAddLanguage && addableLanguages.length > 0 && (
              <Select
                size="compact"
                className={styles.addLang}
                ariaLabel="เพิ่มภาษาคำบรรยาย"
                title="เพิ่มแทร็กภาษาอื่น"
                icon={<Plus size={14} aria-hidden="true" />}
                displayValue={<span>เพิ่มภาษา</span>}
                value=""
                options={addableLanguages}
                onChange={code => {
                  const nextIndex = tracks.length;
                  onAddLanguage(code);
                  setCompare(true);
                  setInsertFocus(prev => ({ token: prev.token + 1, key: nextIndex + '-0' }));
                }}
              />
            )}
            <span>{cues.length} ประโยค</span>
          </div>
        )}
        <CueList
          items={filteredCues} selected={selected} search={search} onSearch={onSearch}
          expanded={expanded} onSelect={select} onUndo={onUndo}
        >
          <SubtitleInsert cues={cues} currentMs={currentMs} selectedCue={cue} durationMs={durationMs}
            onInsert={insert} onPause={() => playerRef.current?.pause()} />
        </CueList>
        {expanded && inspector && <SubtitleSplitter kind="inspector" className={styles.inspectorDivider} />}
        {!expanded && sidebar && inspectorSlot ? createPortal(inspector, inspectorSlot) : inspector}
      </div>
    </>
  );
}
