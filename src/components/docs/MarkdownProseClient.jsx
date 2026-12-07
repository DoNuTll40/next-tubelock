'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { List } from 'lucide-react';

function DetailsOutlineButton({ detailsEl, headings }) {
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(headings[0]?.id || '');
  const [menuPos, setMenuPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  // Compute dropdown anchor position when opening
  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(window.innerWidth - 24, 300);
    const rightGap = Math.max(12, window.innerWidth - rect.right);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 240 && rect.top > 240;

    setMenuPos({
      right: rightGap,
      top: openUpward ? undefined : rect.bottom + 6,
      bottom: openUpward ? window.innerHeight - rect.top + 6 : undefined,
      width,
    });
    setOpen(true);
  };

  // Track active heading inside this <details> on scroll while open
  useEffect(() => {
    if (!open) return;

    const handleOutside = (e) => {
      if (
        !triggerRef.current?.contains(e.target) &&
        !menuRef.current?.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleReposition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const rightGap = Math.max(12, window.innerWidth - rect.right);
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < 240 && rect.top > 240;
      setMenuPos((prev) =>
        prev
          ? {
              ...prev,
              right: rightGap,
              top: openUpward ? undefined : rect.bottom + 6,
              bottom: openUpward ? window.innerHeight - rect.top + 6 : undefined,
            }
          : prev
      );
    };

    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open]);

  const handleJump = (item) => {
    setActiveId(item.id);
    setOpen(false);
    if (!detailsEl.hasAttribute('open')) {
      detailsEl.setAttribute('open', '');
    }
    requestAnimationFrame(() => {
      item.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="สารบัญหัวข้อในส่วนนี้"
        aria-haspopup="listbox"
        aria-expanded={open}
        title="สารบัญหัวข้อในส่วนนี้"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open) setOpen(false);
          else openMenu();
        }}
        className={`ml-auto inline-flex items-center justify-center size-7 rounded-lg border transition cursor-pointer shrink-0 ${
          open
            ? 'bg-white dark:bg-[#242424] border-[#FF7A00] text-[#FF7A00] ring-2 ring-[#FF7A00]/15'
            : 'bg-transparent border-transparent hover:bg-black/5 dark:hover:bg-white/10 text-[#6C655D] dark:text-[#9A9A9A] hover:text-[#212529] dark:hover:text-[#F1F1F1]'
        }`}
      >
        <List className="size-4" aria-hidden="true" />
      </button>

      {open &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label="หัวข้อรายละเอียดทางเทคนิค"
            style={{
              position: 'fixed',
              right: `${menuPos.right}px`,
              top: menuPos.top != null ? `${menuPos.top}px` : undefined,
              bottom: menuPos.bottom != null ? `${menuPos.bottom}px` : undefined,
              width: `${menuPos.width}px`,
            }}
            className="z-[90] rounded-2xl border border-[#E5DFD5] dark:border-white/12 bg-white dark:bg-[#191818] shadow-2xl py-1.5 px-1.5 animate-fadeIn"
          >
            <div className="max-h-72 overflow-y-auto overscroll-contain space-y-0.5">
              {headings.map((item) => {
                const isActive = item.id === activeId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => handleJump(item)}
                    className={`relative w-full flex items-center gap-2.5 pl-3 pr-3 py-2 rounded-xl text-xs text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#FFF4EB] dark:bg-white/[0.08] text-[#212529] dark:text-[#F5F5F5] font-semibold'
                        : 'text-[#57524A] dark:text-[#CCCCCC] hover:bg-[#F7F4EE] dark:hover:bg-white/[0.05] hover:text-[#212529] dark:hover:text-white'
                    }`}
                  >
                    {/* GitHub-style left active indicator bar in TubeLock Orange */}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0.5 top-2 bottom-2 w-[3px] rounded-full bg-[#FF7A00]"
                      />
                    )}
                    <span className="line-clamp-2 leading-snug">{item.title}</span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export default function MarkdownProseClient({ html, className }) {
  const containerRef = useRef(null);
  const [outlineSlots, setOutlineSlots] = useState([]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const createdSlots = [];
    const nextSlots = [];

    const detailsNodes = root.querySelectorAll('details');
    detailsNodes.forEach((detailsEl, dIdx) => {
      const summaryEl = detailsEl.querySelector(':scope > summary');
      if (!summaryEl) return;

      const headingNodes = Array.from(detailsEl.querySelectorAll('h3, h4'));
      if (headingNodes.length < 2) return;

      const headings = headingNodes.map((el, hIdx) => {
        if (!el.id) {
          el.id = `details-${dIdx}-section-${hIdx}`;
        }
        el.classList.add('scroll-mt-20');
        return {
          id: el.id,
          title: (el.textContent || '').trim(),
          el,
        };
      });

      const slot = document.createElement('span');
      slot.className = 'ml-auto inline-flex items-center shrink-0';
      summaryEl.appendChild(slot);
      createdSlots.push(slot);

      nextSlots.push({
        key: `details-outline-${dIdx}`,
        slot,
        detailsEl,
        headings,
      });
    });

    const frame = requestAnimationFrame(() => {
      setOutlineSlots(nextSlots);
    });

    return () => {
      cancelAnimationFrame(frame);
      createdSlots.forEach((slot) => slot.remove());
    };
  }, [html]);

  return (
    <>
      <div
        ref={containerRef}
        className={className}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {outlineSlots.map(({ key, slot, detailsEl, headings }) =>
        createPortal(
          <DetailsOutlineButton detailsEl={detailsEl} headings={headings} />,
          slot,
          key
        )
      )}
    </>
  );
}
