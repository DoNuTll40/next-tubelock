'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { AnimatedTabs } from '@/components/ui/AnimatedTabs';
import Select from '@/components/ui/Select';
import { setMobilePreviewSuppressed } from '@/lib/hoverPreviewPreference';

const FILTER_CHIPS = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'shorts', label: 'Shorts' },
  { id: 'unwatched', label: 'ยังไม่ได้ดู' },
  { id: 'watched', label: 'ดูแล้ว' },
  { id: 'videos', label: 'วิดีโอ' },
  { id: 'recent', label: 'อัปโหลดล่าสุด' },
  { id: 'live', label: 'ไลฟ์สด' },
];

export const DEFAULT_FILTERS = {
  activeChip: 'all',
  sortBy: 'relevance',
  durationFilter: 'all',
  featureFilter: 'all',
};

const groups = [
  {
    field: 'sortBy',
    label: 'จัดเรียงตาม',
    options: [
      { value: 'relevance', label: 'ความเกี่ยวข้อง' },
      { value: 'date', label: 'วันที่อัปโหลด' },
      { value: 'views', label: 'ยอดดู' },
    ],
  },
  {
    field: 'durationFilter',
    label: 'ระยะเวลา',
    options: [
      { value: 'all', label: 'ทั้งหมด' },
      { value: 'short', label: 'สั้น (< 4 นาที)' },
      { value: 'medium', label: 'ปานกลาง (4–20 นาที)' },
      { value: 'long', label: 'ยาว (> 20 นาที)' },
    ],
  },
  {
    field: 'featureFilter',
    label: 'คุณสมบัติ',
    options: [
      { value: 'all', label: 'ทั้งหมด' },
      { value: '4k', label: '4K Ultra HD' },
      { value: '60fps', label: '60 FPS' },
    ],
  },
];

export default function SearchFilters({ mobile, filters, onChange }) {
  const [open, setOpen] = useState(false);
  const filtered = groups.some(({ field }) => filters[field] !== DEFAULT_FILTERS[field]);

  return (
    <div className="sticky top-14 z-30 bg-[#FBF9F5]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#EFECE6] dark:border-white/10 px-4 md:px-6 py-2.5 transition-colors duration-300">
      <div className="max-w-[1190px] mx-auto flex items-center justify-between gap-3">
        <AnimatedTabs
          label="ประเภทผลการค้นหา"
          tabs={FILTER_CHIPS}
          value={filters.activeChip}
          onChange={(activeChip) => onChange({ ...filters, activeChip })}
          behavior="filter"
          variant="pill"
          className="py-0.5"
        />
        <button
          type="button"
          title="ตัวกรองการค้นหา"
          aria-label="ตัวกรองการค้นหา"
          aria-expanded={open}
          aria-haspopup={mobile ? 'dialog' : undefined}
          onClick={() => setOpen(!open)}
          className={`flex items-center justify-center gap-2 rounded-full text-sm font-medium transition cursor-pointer shrink-0 ${mobile ? 'relative size-8 after:absolute after:-inset-1.5' : 'px-3 py-1.5'} ${open || (mobile && filtered)
            ? 'bg-black/10 dark:bg-white/15 text-brand-ink dark:text-brand-light'
            : 'hover:bg-black/5 dark:hover:bg-white/10 text-[#0F0F0F] dark:text-[#F1F1F1]'}`}
        >
          <SlidersHorizontal className="size-4" />
          {!mobile && <span className="hidden sm:inline">ตัวกรอง</span>}
        </button>
      </div>

      {open && (mobile ? (
        <FilterDialog
          filters={filters}
          onDismiss={() => setOpen(false)}
          onApply={(next) => {
            onChange(next);
            setOpen(false);
          }}
        />
      ) : (
        <div className="max-w-[1190px] mx-auto pt-4 pb-2 border-t border-black/10 dark:border-white/10 mt-3 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs animate-in fade-in slide-in-from-top-2 duration-200">
          {groups.map(({ field, label, options }) => (
            <div key={field}>
              <span className="font-semibold uppercase tracking-wider text-[#606060] dark:text-[#AAAAAA] block mb-2">
                {label}
              </span>
              <div className="flex flex-col gap-1.5">
                {options.map((opt) => (
                  <button
                    type="button"
                    key={opt.value}
                    onClick={() => onChange({ ...filters, [field]: opt.value })}
                    className={`text-left py-1 hover:text-[#FF7A00] transition ${filters[field] === opt.value ? 'font-bold text-[#FF7A00]' : 'text-[#606060] dark:text-[#AAAAAA]'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-col justify-start">
            <span className="font-semibold uppercase tracking-wider text-[#606060] dark:text-[#AAAAAA] block mb-2">
              การตั้งค่า
            </span>
            <button
              type="button"
              onClick={() => onChange(DEFAULT_FILTERS)}
              className="text-left text-[#FF7A00] hover:underline py-1 flex items-center gap-1 font-medium"
            >
              <X className="size-3.5" /> รีเซ็ตตัวกรองทั้งหมด
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function FilterDialog({ filters, onApply, onDismiss }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const [draft, setDraft] = useState(filters);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    setMobilePreviewSuppressed('mobile-search-filters', true);
    return () => {
      dialog.close();
      setMobilePreviewSuppressed('mobile-search-filters', false);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
      className="mobile-search-filters fixed inset-0 m-auto h-fit max-h-none w-[calc(100%_-_2rem)] max-w-[300px] overflow-visible border-0 bg-transparent p-0 text-[#212529] backdrop:bg-black/50 dark:text-[#F1F1F1]"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft);
        }}
        className="flex max-h-[calc(100dvh_-_2rem)] flex-col overflow-hidden rounded-2xl border border-[#EFECE6] bg-white text-xs shadow-2xl motion-safe:animate-[fadein_150ms_ease-out] dark:border-white/10 dark:bg-[#181818]"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[#EFECE6] pl-4 pr-1 dark:border-white/10">
          <SlidersHorizontal className="size-4 text-brand-ink dark:text-brand" />
          <h2 id={titleId} className="flex-1 text-sm font-bold">ตัวกรองการค้นหา</h2>
          <button
            type="button"
            aria-label="ปิดตัวกรอง"
            onClick={onDismiss}
            className="grid size-11 place-items-center rounded-full active:bg-black/5 dark:active:bg-white/10"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-1">
          {groups.map(({ field, label, options }) => (
            <Select
              key={field}
              inlineLabel={label}
              highlighted={draft[field] !== DEFAULT_FILTERS[field]}
              options={options}
              value={draft[field]}
              onChange={(value) => setDraft({ ...draft, [field]: value })}
            />
          ))}
        </div>
        <div className="flex shrink-0 items-center justify-between border-t border-[#EFECE6] px-4 py-2.5 dark:border-white/10">
          <button
            type="button"
            onClick={() => setDraft(DEFAULT_FILTERS)}
            className="-ml-2 min-h-8 rounded-xl px-2 font-semibold text-[#606060] active:bg-black/5 dark:text-[#BDBDBD] dark:active:bg-white/10"
          >
            รีเซ็ตทั้งหมด
          </button>
          <button type="submit" className="brand-action min-h-8 cursor-pointer rounded-xl px-4 text-[13px] font-semibold">
            ใช้ตัวกรอง
          </button>
        </div>
      </form>
    </dialog>
  );
}
