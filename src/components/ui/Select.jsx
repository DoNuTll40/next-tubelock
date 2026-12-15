'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export default function Select({
  options = [],
  value,
  onChange,
  placeholder = 'เลือกตัวเลือก...',
  className = '',
  disabled = false,
  inlineLabel,
  highlighted = false,
  size = 'default',
  icon = null,
  displayValue = null,
  ariaLabel,
  title,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const listId = useId();
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const listRef = useRef(null);

  const selectedOption = options.find((opt) => opt.value === value);
  const isFullWidth = className.includes('w-full');
  const isCompact = size === 'compact' && !inlineLabel;
  const usesFixedPopover = Boolean(inlineLabel || isCompact);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const list = listRef.current;
    const container = containerRef.current;

    function positionList(event) {
      if (event?.target === list) return;
      const rect = container.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const maxCap = isCompact ? 320 : 256;
      const upward = below < Math.min(list.scrollHeight, maxCap) + 14 && rect.top > below;
      list.style.maxHeight = `${Math.min(maxCap, (upward ? rect.top : below) - 14)}px`;
      // Keep inline and compact menus outside scrolling or overflow-hidden parents.
      if (inlineLabel) {
        list.style.right = `${window.innerWidth - rect.right}px`;
        list.style.top = upward ? 'auto' : `${rect.bottom + 4}px`;
        list.style.bottom = upward ? `${window.innerHeight - rect.top + 4}px` : 'auto';
      } else if (isCompact) {
        const listWidth = Math.max(list.offsetWidth, rect.width);
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - listWidth - 8));
        list.style.left = `${left}px`;
        list.style.right = 'auto';
        list.style.top = upward ? 'auto' : `${rect.bottom + 6}px`;
        list.style.bottom = upward ? `${window.innerHeight - rect.top + 6}px` : 'auto';
      } else {
        list.style.top = upward ? 'auto' : 'calc(100% + 6px)';
        list.style.bottom = upward ? 'calc(100% + 6px)' : 'auto';
      }
    }

    function closeOutside(event) {
      if (!container.contains(event.target)) setIsOpen(false);
    }

    positionList();
    const current = list.querySelector('[aria-selected="true"]') || list.querySelector('[role="option"]');
    if (current) {
      current.focus({ preventScroll: true });
      list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    window.addEventListener('resize', positionList);
    if (usesFixedPopover) window.addEventListener('scroll', positionList, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside);
      window.removeEventListener('resize', positionList);
      window.removeEventListener('scroll', positionList, true);
    };
  }, [isOpen, inlineLabel, isCompact, usesFixedPopover]);

  function closeList() {
    setIsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event) {
    if (isOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeList();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (!isOpen) {
      setIsOpen(true);
      return;
    }
    const items = Array.from(listRef.current.querySelectorAll('[role="option"]'));
    const index = items.indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : index + (event.key === 'ArrowDown' ? 1 : -1);
    items[next]?.focus();
  }

  return (
    <div ref={containerRef} onKeyDown={handleKeyDown} className={`relative text-left select-none ${inlineLabel ? 'block' : 'inline-block'} ${className}`}>
      {/* Trigger Button */}
      <button
        ref={triggerRef}
        id={`${listId}-trigger`}
        type="button"
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listId : undefined}
        aria-expanded={isOpen}
        className={inlineLabel
          ? 'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-xl text-xs font-semibold focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50'
          : isCompact
          ? `flex h-[31px] items-center justify-between gap-1.5 rounded-[9px] px-2.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-brand ${
            disabled
              ? 'cursor-default bg-[#efeee9] dark:bg-[#242424] text-[#6a625b] dark:text-[#adadad]'
              : isOpen
              ? 'cursor-pointer bg-[#efeee9] dark:bg-[#242424] text-[#994000] dark:text-[#ff9a3d] ring-1 ring-[#ff7a00]'
              : 'cursor-pointer bg-[#efeee9] dark:bg-[#242424] hover:text-[#994000] dark:hover:text-[#ff9a3d] text-[#211e1a] dark:text-[#f6f6f6]'
          }`
          : `w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer border ${
          disabled
            ? 'opacity-50 cursor-not-allowed bg-[#EFECE6] dark:bg-white/5 border-transparent text-[#8C857B]'
            : isOpen
            ? 'bg-white dark:bg-[#1f1f1f] border-[#FF7A00] ring-3 ring-[#FF7A00]/15 text-[#212529] dark:text-[#F1F1F1] shadow-xs'
            : 'bg-[#FBF9F5] dark:bg-[#181818] hover:bg-white dark:hover:bg-[#1f1f1f] border-[#E5DFD5] dark:border-white/10 hover:border-[#D5CFC5] text-[#212529] dark:text-[#F1F1F1] shadow-2xs'
        }`}
      >
        {inlineLabel && <span className="shrink-0">{inlineLabel}</span>}
        <span className={inlineLabel
          ? `flex min-h-8 min-w-0 items-center gap-1.5 rounded-xl pr-2 pl-3 ${isOpen ? 'ring-1 ring-brand' : ''} ${highlighted
            ? 'bg-[#FFF0DE] text-brand-ink dark:bg-[#402911] dark:text-brand-light'
            : 'bg-black/5 text-[#4A4540] dark:bg-white/7 dark:text-[#D0D0D0]'}`
          : 'contents'}
        >
          {icon}
          {displayValue ?? <span className="truncate">{selectedOption ? selectedOption.label : placeholder}</span>}
          {(!isCompact || !disabled) && (
            <ChevronDown
              className={`shrink-0 transition-transform duration-200 ${inlineLabel || isCompact ? 'size-3.5' : 'size-4 text-[#8C857B] dark:text-[#AAAAAA]'} ${isOpen ? 'rotate-180' : ''}`}
            />
          )}
        </span>
      </button>

      {/* Popover Dropdown Menu */}
      {isOpen && (
        <div
          ref={listRef}
          id={listId}
          aria-labelledby={`${listId}-trigger`}
          role="listbox"
          className={`z-50 space-y-0.5 overflow-y-auto overscroll-contain border border-[#E5DFD5] bg-white px-1 shadow-xl motion-safe:animate-[fadeIn_150ms_ease-out] dark:border-white/10 dark:bg-[#242424] ${inlineLabel
            ? 'fixed w-[196px] max-w-[calc(100vw_-_4rem)] rounded-xl py-1'
            : isCompact
            ? 'fixed min-w-[164px] max-w-[calc(100vw_-_1rem)] rounded-xl py-1'
            : `absolute rounded-2xl py-2 ${isFullWidth ? 'inset-x-0 w-full' : 'right-0 min-w-[230px] max-w-[340px] w-max'}`}`}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            const Icon = opt.icon;

            return (
              <button
                key={String(opt.value)}
                type="button"
                role="option"
                aria-selected={isSelected}
                tabIndex={-1}
                onClick={() => {
                  closeList();
                  onChange?.(opt.value);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 ${isCompact ? 'py-1.5' : 'py-2'} rounded-lg text-xs text-left transition-colors cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand ${inlineLabel ? 'min-h-9' : ''} ${
                  isSelected
                    ? 'bg-[#FFF0DE] dark:bg-[#513015] text-brand-ink dark:text-brand-light font-bold'
                    : 'text-[#212529] dark:text-[#E1E1E1] hover:bg-[#F7F4EE] dark:hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {Icon && (
                    <Icon className={`w-4 h-4 shrink-0 ${isSelected ? 'text-current' : 'text-[#8C857B] dark:text-[#AAAAAA]'}`} />
                  )}
                  <div className="flex flex-col min-w-0">
                    <span className="truncate">{opt.label}</span>
                    {opt.desc && (
                      <span className="text-[10px] text-[#8C857B] dark:text-[#AAAAAA] font-normal truncate mt-0.5">
                        {opt.desc}
                      </span>
                    )}
                  </div>
                </div>

                {isSelected && (
                  <Check className="w-4 h-4 shrink-0 stroke-[2.5]" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Export as Dropdown alias
export { Select as Dropdown };
