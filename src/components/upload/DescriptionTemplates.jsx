'use client';

import { useRef, useState } from 'react';
import { BookMarked, Trash2, X } from 'lucide-react';
import { useSession } from '@/context/SessionContext';
import { accessTemplates, templateText } from '@/lib/descriptionTemplates.mjs';

export default function DescriptionTemplates({ editor, disabled }) {
  const session = useSession();
  const key = 'tubelock:description-templates:' + session?.id;
  const dialog = useRef(null);
  const [items, setItems] = useState([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!session?.id) return null;

  async function open() {
    setBusy(true);
    setItems([]);
    dialog.current.showModal();
    setName('');
    setMessage('');
    setError('');
    try {
      setItems(await accessTemplates(key));
    } catch {
      setItems([]);
      setError('เปิดเทมเพลตไม่ได้ โปรดตรวจสอบที่เก็บข้อมูลของเบราว์เซอร์');
    } finally {
      setBusy(false);
    }
  }

  async function change(label, text) {
    if (busy) return;
    setError('');
    setMessage('');
    if (text === '') return setError('กรุณาใส่ข้อความในคำอธิบายก่อนบันทึก');
    try {
      setBusy(true);
      const current = await accessTemplates(key);
      if (text === null || current.some(item => item.name === label)) {
        const action = text === null ? 'ลบ' : 'บันทึกทับ';
        if (!window.confirm(action + 'เทมเพลต “' + label + '” หรือไม่?')) return;
      }
      setItems(await accessTemplates(key, { name: label, text }));
      setName('');
      setMessage(text === null ? 'ลบเทมเพลตแล้ว' : 'บันทึกเทมเพลตแล้ว');
    } catch (reason) {
      setError(reason?.name === 'QuotaExceededError'
        ? 'พื้นที่จัดเก็บเต็ม ยังไม่ได้บันทึกเทมเพลต'
        : 'บันทึกเทมเพลตไม่ได้ (' + (reason?.name || 'StorageError') + ') ลองอีกครั้ง');
    } finally {
      setBusy(false);
    }
  }

  function apply(text) {
    try {
      if (editor.current?.appendTemplate(text)) return dialog.current.close();
    } catch {
      // Keep the template available for retry.
    }
    setError('เพิ่มเทมเพลตไม่ได้ โปรดลองอีกครั้ง');
  }

  return <div>
    <button type="button" disabled={disabled || busy} onClick={open} aria-haspopup="dialog"
      title="เทมเพลตคำอธิบาย" aria-label="เทมเพลตคำอธิบาย"
      className="flex items-center gap-1.5 rounded-lg border border-orange-500/40 bg-orange-500/10 px-2 py-1.5 text-xs font-semibold text-orange-700 dark:text-orange-400">
      <BookMarked size={16} /><span className="hidden sm:inline">เทมเพลต</span>
    </button>
    <dialog ref={dialog} aria-label="เทมเพลตคำอธิบาย"
      className="m-auto max-h-[80dvh] w-[min(92vw,28rem)] overflow-auto rounded-2xl border border-[var(--upload-line)] bg-[var(--upload-surface)] p-5 text-sm text-[var(--upload-text)] shadow-xl backdrop:bg-black/60">
      <div className="flex items-center justify-between">
        <strong className="text-base">เทมเพลตคำอธิบาย</strong>
        <button type="button" aria-label="ปิดเทมเพลต" onClick={() => dialog.current.close()}><X size={20} /></button>
      </div>
      <div className="my-3 text-xs leading-relaxed text-[var(--upload-muted)]">
        บันทึกข้อความและ Markdown ในเบราว์เซอร์นี้เฉพาะบัญชีของคุณ ไม่รวมรูปและอัลบั้ม
      </div>
      <div className="flex gap-2">
        <input className="min-w-0 flex-1 rounded-lg border border-[var(--upload-line)] bg-[var(--upload-input)] px-3"
          placeholder="ตั้งชื่อเทมเพลต" aria-label="ชื่อเทมเพลต" maxLength={80} value={name} disabled={busy}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (name.trim()) change(name.trim(), templateText(editor.current?.getTemplateMarkdown() ?? ''));
            }
          }} />
        <button type="button" className="rounded-lg bg-orange-600 px-3 py-2 font-semibold text-white"
          disabled={busy || !name.trim()} onClick={() => change(name.trim(), templateText(editor.current?.getTemplateMarkdown() ?? ''))}>บันทึก</button>
      </div>
      <div role="status" className="my-2 text-xs">{busy ? 'กำลังดำเนินการ…' : error || message}</div>
      {!busy && !items.length && !error && <div className="py-4 text-center text-[var(--upload-muted)]">ยังไม่มีเทมเพลต</div>}
      {items.map(item => <div key={item.name} className="flex items-center gap-3 border-t border-[var(--upload-line)] py-3">
        <div className="min-w-0 flex-1">
          <strong className="block truncate">{item.name}</strong>
          <div className="truncate text-xs text-[var(--upload-muted)]">{item.text}</div>
        </div>
        <button type="button" onClick={() => apply(item.text)} className="rounded-lg bg-orange-500/10 px-2 py-1.5 text-xs font-semibold text-orange-700 dark:text-orange-400">เพิ่มต่อท้าย</button>
        <button type="button" aria-label={'ลบเทมเพลต ' + item.name} onClick={() => change(item.name, null)}><Trash2 size={16} /></button>
      </div>)}
    </dialog>
  </div>;
}
