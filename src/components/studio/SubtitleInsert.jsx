'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Captions, Plus, X } from 'lucide-react';
import { formatMsToSrtTimestamp as timestamp } from '@/lib/subtitleUtils';
import { suggestInsertRange, validateInsert } from '@/lib/subtitleInsert.mjs';
import styles from './SubtitleInsert.module.css';

function InsertDialog({ at, range, cues, durationMs, onInsert, onClose }) {
  const dialog = useRef(null);
  const text = useRef(null);
  const titleId = useId();
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    text.current?.focus();
  }, []);

  function submit(event) {
    event.preventDefault();
    const draft = Object.fromEntries(new FormData(event.currentTarget));
    const result = validateInsert(draft, cues, durationMs);
    if (result.error) {
      setError(result.error);
      return;
    }
    dialog.current.close();
    onInsert(result.cue);
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onClose={onClose}
      onKeyDown={event => event.stopPropagation()}>
      <header>
        <Captions size={18} />
        <h2 id={titleId}>แทรกซับใหม่</h2>
        <button type="button" aria-label="ปิดหน้าต่างแทรกซับ" onClick={() => dialog.current.close()}><X size={17} /></button>
      </header>
      {!range ? (
        <p>ไม่มีช่วงว่างยาวพอสำหรับซับใหม่ ลองปรับเวลาซับเดิมให้มีช่องว่างอย่างน้อย 0.2 วินาที</p>
      ) : (
        <form onSubmit={submit} onChange={() => setError('')}>
          {range.startMs !== at && <p>พื้นที่ที่หัวอ่าน {timestamp(at)} ไม่พอ เลือกช่วงว่างใกล้ที่สุดไว้ให้แล้ว</p>}
          <div className={styles.times}>
            <label>เริ่ม<input aria-label="เวลาเริ่มซับใหม่" name="start" defaultValue={timestamp(range.startMs)} spellCheck={false} /></label>
            <label>สิ้นสุด<input aria-label="เวลาสิ้นสุดซับใหม่" name="end" defaultValue={timestamp(range.endMs)} spellCheck={false} /></label>
          </div>
          <label>
            ข้อความซับใหม่
            <textarea
              ref={text} name="text" rows={3} placeholder="พิมพ์ข้อความซับ…" spellCheck={false}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form.requestSubmit();
                }
              }}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" onClick={() => dialog.current.close()}>ยกเลิก</button>
            <button type="submit" title="เพิ่มซับ (Ctrl + Enter)"><Plus size={15} />เพิ่มซับ</button>
          </footer>
        </form>
      )}
    </dialog>
  );
}

export default function SubtitleInsert({ cues, currentMs, durationMs, onInsert, onPause }) {
  const [draft, setDraft] = useState(null);

  function open() {
    onPause();
    setDraft({ at: Math.round(currentMs), range: suggestInsertRange(cues, currentMs, durationMs) });
  }

  return (
    <>
      <button type="button" className={styles.trigger} aria-label="แทรกซับ" title="แทรกซับที่หัวอ่าน" aria-haspopup="dialog" onClick={open}>
        <Plus size={15} /><b>แทรกซับ</b>
      </button>
      {draft && createPortal(
        <InsertDialog {...draft} cues={cues} durationMs={durationMs} onInsert={onInsert} onClose={() => setDraft(null)} />,
        document.body,
      )}
    </>
  );
}
