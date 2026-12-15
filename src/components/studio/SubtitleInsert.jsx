'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { findQuickInsertRange } from '@/lib/subtitleInsert.mjs';
import styles from './SubtitleInsert.module.css';

const DEFAULT_TEXT = 'ข้อความใหม่';

export default function SubtitleInsert({ cues, currentMs, selectedCue, durationMs, onInsert, onPause }) {
  const [notice, setNotice] = useState('');
  const timerRef = useRef(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  function handleQuickInsert(event) {
    if (event.detail > 0) event.currentTarget.blur();
    onPause?.();
    const range = findQuickInsertRange(cues, currentMs, selectedCue, durationMs);
    if (!range) {
      setNotice('ไม่มีช่วงว่างพอ');
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setNotice(''), 2500);
      return;
    }
    setNotice('');
    onInsert({ startMs: range.startMs, endMs: range.endMs, text: DEFAULT_TEXT });
  }

  return (
    <button
      type="button"
      className={styles.trigger}
      aria-label="แทรกซับใหม่"
      title={notice || 'แทรก "ข้อความใหม่" ที่ตำแหน่งหัวอ่าน หรือต่อท้ายประโยคที่เลือก'}
      data-error={notice ? 'true' : undefined}
      onClick={handleQuickInsert}
    >
      <Plus size={15} />
      <b>{notice || 'แทรกซับ'}</b>
    </button>
  );
}
