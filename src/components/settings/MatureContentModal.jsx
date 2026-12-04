'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  animate,
  AnimatePresence,
  LayoutGroup,
  motion,
  useDragControls,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'framer-motion';
import {
  AlertCircle,
  Check,
  Clock,
  Eye,
  Flame,
  Loader2,
  LockKeyhole,
  Monitor,
  ShieldAlert,
  Timer,
  X,
} from 'lucide-react';
import {
  MATURE_MODES,
  MATURE_UNLOCK_DURATIONS,
  validateAdultBirthDate,
} from '@/lib/posterPreference';
import { useViewMode } from '@/context/ViewModeContext';
import Select from '@/components/ui/Select';

// Google Material Design 3 motion curves & spatial spring physics
const M3_EMPHASIZED_DECELERATE = [0.05, 0.7, 0.1, 1.0];
const M3_EMPHASIZED_ACCELERATE = [0.3, 0.0, 0.8, 0.15];
const M3_SHEET_SNAP_SPRING = { type: 'spring', stiffness: 460, damping: 38, mass: 0.85 };
const SELECTION_SPRING = { type: 'spring', stiffness: 430, damping: 34 };

let activeScrollLocks = 0;
let savedBodyOverflow = '';
let savedBodyPaddingRight = '';

function acquireBodyScrollLock() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  const html = document.documentElement;
  const body = document.body;

  if (activeScrollLocks === 0) {
    savedBodyOverflow = body.style.overflow;
    savedBodyPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - html.clientWidth;
    body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }
  }
  activeScrollLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeScrollLocks = Math.max(0, activeScrollLocks - 1);
    if (activeScrollLocks === 0) {
      body.style.overflow = savedBodyOverflow;
      body.style.paddingRight = savedBodyPaddingRight;
    }
  };
}

const THAI_MONTHS = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

const DURATION_OPTIONS = [
  {
    id: MATURE_UNLOCK_DURATIONS.SESSION,
    title: 'เฉพาะเซสชันนี้',
    badge: 'แนะนำ',
    description: 'ปิดเบราว์เซอร์เมื่อไร ระบบจะซ่อนกลับให้อัตโนมัติ',
    icon: Clock,
  },
  {
    id: MATURE_UNLOCK_DURATIONS.ONE_HOUR,
    title: 'เปิดไว้ 1 ชั่วโมง',
    badge: null,
    description: 'ครบ 60 นาทีแล้วฟีดจะกลับไปซ่อนเนื้อหา 18+ อัตโนมัติ',
    icon: Timer,
  },
  {
    id: MATURE_UNLOCK_DURATIONS.DEVICE,
    title: 'เปิดไว้บนอุปกรณ์นี้',
    badge: null,
    description: 'แสดงต่อเนื่องจนกว่าจะกดซ่อนเอง (ไม่ซิงก์ไปอุปกรณ์อื่น)',
    icon: Monitor,
  },
];

function MatureContentModalDialog({
  targetMode,
  currentDuration = null,
  isAgeVerified = false,
  onClose,
  onConfirm,
}) {
  const { isMobile } = useViewMode();
  const titleId = useId();
  const durationGroupName = useId();
  const reduceMotion = useReducedMotion();

  const sheetRef = useRef(null);
  const dragControls = useDragControls();
  const sheetY = useMotionValue(0);
  const dragScrimOpacity = useTransform(sheetY, (offset) =>
    typeof offset === 'number' ? 1 - Math.min(0.8, Math.max(0, offset) / 340) : 1
  );
  const didDragRef = useRef(false);

  const currentYear = useMemo(() => new Date().getFullYear(), []);
  const yearSelectOptions = useMemo(() => {
    const list = [];
    for (let y = currentYear; y >= 1920; y -= 1) {
      list.push({
        value: String(y),
        label: `${y + 543} (${y})`,
      });
    }
    return list;
  }, [currentYear]);

  const monthSelectOptions = useMemo(
    () => THAI_MONTHS.map((label, idx) => ({ value: String(idx + 1), label })),
    []
  );

  const [birthDay, setBirthDay] = useState('');
  const [birthMonth, setBirthMonth] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [duration, setDuration] = useState(
    () => currentDuration || MATURE_UNLOCK_DURATIONS.SESSION
  );
  const [hasSwitchedDuration, setHasSwitchedDuration] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const requestClose = useCallback(() => {
    if (!submitting) {
      onClose?.();
    }
  }, [submitting, onClose]);

  // Escape key dismissal (if a Select listbox is open, let Select close first)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        if (document.querySelector('[role="listbox"]')) return;
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [submitting, onClose]);

  const maxDayInMonth = useMemo(() => {
    const m = Number(birthMonth);
    const y = Number(birthYear) || 2000;
    if (!m) return 31;
    return new Date(y, m, 0).getDate();
  }, [birthMonth, birthYear]);

  const daySelectOptions = useMemo(
    () =>
      Array.from({ length: maxDayInMonth }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
    [maxDayInMonth]
  );

  // Clamp displayed day purely during render if user switched to a shorter month
  const effectiveBirthDay =
    birthDay && Number(birthDay) > maxDayInMonth ? String(maxDayInMonth) : birthDay;

  const isOnlyTarget = targetMode === MATURE_MODES.ONLY;
  const isVisibleTarget = targetMode === MATURE_MODES.VISIBLE;
  const birthDateFilled = Boolean(effectiveBirthDay && birthMonth && birthYear);
  const canSubmit =
    !submitting &&
    acceptedTerms &&
    (isAgeVerified || birthDateFilled);

  // M3 Bottom Sheet drag start (from 48dp drag handle zone or sheet header, ignoring close button)
  const startSheetDrag = (event) => {
    if (!isMobile || submitting) return;
    if (event.target.closest('[data-no-sheet-drag="true"]')) return;
    didDragRef.current = false;
    dragControls.start(event);
  };

  // M3 Bottom Sheet release physics: velocity fling or distance threshold dismisses; otherwise smooth spring snap-back
  const finishSheetDrag = (event, { offset, velocity }) => {
    const height = sheetRef.current?.offsetHeight || 420;
    const distance = Math.max(0, sheetY.get());
    const dismissDistance = Math.min(140, height * 0.28);
    const isDownwardFlick = offset.y > 12 && velocity.y > 480;

    if (event.type !== 'pointercancel' && (distance > dismissDistance || isDownwardFlick)) {
      requestClose();
    } else {
      animate(sheetY, 0, reduceMotion ? { duration: 0 } : M3_SHEET_SNAP_SPRING);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg('');

    if (!acceptedTerms) {
      setErrorMsg('กรุณาติ๊กยืนยันก่อนดำเนินการต่อ');
      return;
    }

    let ageVerification = null;
    if (!isAgeVerified) {
      const check = validateAdultBirthDate({
        year: Number(birthYear),
        month: Number(birthMonth),
        day: Number(effectiveBirthDay),
      });
      if (!check.valid) {
        setErrorMsg(check.message);
        return;
      }
      ageVerification = {
        year: Number(birthYear),
        month: Number(birthMonth),
        day: Number(effectiveBirthDay),
        acceptedTerms: true,
      };
    }

    try {
      setSubmitting(true);
      const result = await onConfirm?.({
        mode: targetMode,
        duration,
        ageVerification,
      });
      if (result && result.ok === false) {
        setErrorMsg(result.error || 'ไม่สามารถยืนยันข้อมูลได้ กรุณาลองใหม่อีกครั้ง');
        setSubmitting(false);
        return;
      }
      onClose?.();
    } catch {
      setErrorMsg('เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่อีกครั้ง');
      setSubmitting(false);
    }
  };

  const sheetMotionProps = isMobile
    ? {
        style: { y: sheetY },
        initial: { y: reduceMotion ? 0 : '100%' },
        animate: { y: 0 },
        exit: {
          y: '100%',
          transition: {
            duration: reduceMotion ? 0 : 0.2,
            ease: M3_EMPHASIZED_ACCELERATE,
          },
        },
        transition: reduceMotion
          ? { duration: 0 }
          : { duration: 0.34, ease: M3_EMPHASIZED_DECELERATE },
        drag: 'y',
        dragControls,
        dragListener: false,
        dragMomentum: false,
        dragConstraints: { top: 0 },
        dragElastic: 0,
        onDrag: () => {
          if (Math.abs(sheetY.get()) > 6) {
            didDragRef.current = true;
          }
        },
        onDragEnd: finishSheetDrag,
      }
    : {
        initial: reduceMotion ? false : { opacity: 0, y: 14 },
        animate: { opacity: 1, y: 0 },
        exit: {
          opacity: 0,
          y: 10,
          transition: {
            duration: reduceMotion ? 0 : 0.15,
            ease: M3_EMPHASIZED_ACCELERATE,
          },
        },
        transition: reduceMotion
          ? { duration: 0 }
          : { duration: 0.24, ease: M3_EMPHASIZED_DECELERATE },
      };

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 1 }}
      className={`fixed inset-0 z-[9999] flex overflow-hidden overscroll-none select-none ${
        isMobile ? 'flex-col justify-end' : 'items-center justify-center p-4'
      }`}
    >
      {/* Crisp M3 Modal Scrim with live drag opacity scrubbing (no backdrop-blur jank) */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: reduceMotion ? 0 : 0.2, ease: 'easeOut' }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={requestClose}
        className="absolute inset-0 touch-none"
      >
        <motion.div
          className="absolute inset-0 bg-black/55"
          style={isMobile ? { opacity: dragScrimOpacity } : undefined}
        />
      </motion.div>

      {/* Dialog / Material 3 Modal Bottom Sheet Container */}
      <motion.div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        {...sheetMotionProps}
        className={`relative z-10 mx-auto flex w-full flex-col bg-white dark:bg-[#181818] shadow-2xl will-change-transform ${
          isMobile
            ? 'max-w-[640px] max-h-[calc(100dvh_-_max(1rem,env(safe-area-inset-top)))] rounded-t-[28px] border-t border-[#EFECE6] dark:border-white/12 overflow-hidden'
            : 'max-w-lg max-h-[min(90dvh,46rem)] rounded-3xl border border-[#EFECE6] dark:border-white/10 overflow-visible'
        }`}
      >
        {/* Material Design 3 Drag Handle: 32dp x 4dp visual pill inside an accessible 48dp touch target */}
        {isMobile && (
          <div
            onPointerDown={startSheetDrag}
            className="flex h-12 shrink-0 touch-none cursor-grab items-center justify-center active:cursor-grabbing"
          >
            <button
              type="button"
              aria-label="ลากลงหรือแตะเพื่อปิดหน้าต่าง"
              onClick={() => {
                if (didDragRef.current) {
                  didDragRef.current = false;
                  return;
                }
                requestClose();
              }}
              className="group flex h-12 w-24 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#FF7A00] cursor-grab active:cursor-grabbing"
            >
              <span
                aria-hidden="true"
                className="h-1 w-8 rounded-full bg-[#79747E]/45 transition-colors group-hover:bg-[#79747E]/70 group-active:bg-[#FF7A00] dark:bg-white/35 dark:group-hover:bg-white/55 dark:group-active:bg-[#FF963D]"
              />
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* Pinned Header (also draggable on mobile for effortless dismissal) */}
          <div
            onPointerDown={startSheetDrag}
            className={`flex shrink-0 items-start justify-between gap-3 border-b border-[#F5F2EB] dark:border-white/10 ${
              isMobile ? 'touch-none px-5 pt-0 pb-3.5' : 'px-6 pt-5 pb-4'
            }`}
          >
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-[#FF7A00]/12 border border-[#FF7A00]/25 text-[#FF7A00] flex items-center justify-center shrink-0 mt-0.5">
                {isOnlyTarget ? (
                  <Flame className="w-4.5 h-4.5 sm:w-5 sm:h-5 text-rose-500" />
                ) : isVisibleTarget ? (
                  <Eye className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
                ) : (
                  <LockKeyhole className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
                )}
              </div>
              <div className="min-w-0">
                <h3
                  id={titleId}
                  className="text-sm sm:text-base font-bold text-[#212529] dark:text-[#F1F1F1] leading-snug"
                >
                  {isOnlyTarget
                    ? 'ยืนยันการเปิดโหมดเฉพาะฟีด 18+'
                    : isVisibleTarget
                      ? 'ยืนยันการแสดงเนื้อหา 18+ แบบเปิดภาพปก'
                      : 'ยืนยันการแสดงเนื้อหา 18+ ในฟีด (ซ่อนภาพปก)'}
                </h3>
                <p className="text-[11px] sm:text-xs text-[#6F665D] dark:text-[#AAAAAA] mt-0.5 leading-relaxed">
                  {isOnlyTarget
                    ? 'หน้าแรก ค้นหา แฮชแท็ก ช่อง และคลิปแนะนำจะแสดงเฉพาะวิดีโอ 18+ อย่างเดียว พร้อมเปิดภาพปกจริงอัตโนมัติ'
                    : isVisibleTarget
                      ? 'วิดีโอเรตผู้ใหญ่จะปรากฏปนในหน้าแรก ค้นหา และคลิปแนะนำ พร้อมเปิดภาพปกจริงอัตโนมัติ'
                      : 'วิดีโอเรตผู้ใหญ่จะปรากฏปนในหน้าแรก ค้นหา และคลิปแนะนำ โดยยังคงหน้ากากบังภาพปกไว้ก่อน'}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-no-sheet-drag="true"
              onClick={requestClose}
              aria-label="ปิดหน้าต่าง"
              className="p-2 -mr-1 -mt-0.5 rounded-full text-[#8C857B] hover:text-[#212529] dark:hover:text-[#F1F1F1] hover:bg-[#F5F2EB] dark:hover:bg-white/10 transition cursor-pointer shrink-0"
            >
              <X className="w-4.5 h-4.5" />
            </button>
          </div>

          {/* Scrollable Body (unclipped on desktop so Select popovers float freely) */}
          <div
            className={`min-h-0 flex-1 overscroll-contain flex flex-col gap-4 sm:gap-5 ${
              isMobile
                ? 'overflow-y-auto px-5 py-4'
                : 'overflow-visible px-6 py-5'
            }`}
          >
            {/* Section 1: First-time Account Age Verification (using TubeLock custom Select) */}
            {!isAgeVerified && (
              <div className="relative z-20 rounded-2xl border border-[#EFECE6] dark:border-white/10 bg-[#FBF9F5] dark:bg-white/[0.03] p-3.5 sm:p-4 flex flex-col gap-3">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#FF7A00] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1]">
                      ยืนยันอายุ 18+ (ครั้งแรกของบัญชี)
                    </p>
                    <p className="text-[11px] text-[#6F665D] dark:text-[#AAAAAA] mt-0.5 leading-relaxed">
                      กรอกวันเกิดเพื่อยืนยันว่าอายุครบ 18 ปีบริบูรณ์ ระบบบันทึกเฉพาะสถานะการยืนยันและไม่จัดเก็บวันเกิดของคุณ
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                  <div className="flex flex-col gap-1 min-w-0">
                    <span className="text-[11px] font-semibold text-[#6F665D] dark:text-[#AAAAAA]">
                      วัน
                    </span>
                    <Select
                      value={effectiveBirthDay}
                      onChange={(val) => {
                        setBirthDay(val);
                        setErrorMsg('');
                      }}
                      options={daySelectOptions}
                      placeholder="วัน"
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1 min-w-0">
                    <span className="text-[11px] font-semibold text-[#6F665D] dark:text-[#AAAAAA]">
                      เดือน
                    </span>
                    <Select
                      value={birthMonth}
                      onChange={(val) => {
                        setBirthMonth(val);
                        setErrorMsg('');
                      }}
                      options={monthSelectOptions}
                      placeholder="เดือน"
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1 min-w-0">
                    <span className="text-[11px] font-semibold text-[#6F665D] dark:text-[#AAAAAA]">
                      ปี (พ.ศ.)
                    </span>
                    <Select
                      value={birthYear}
                      onChange={(val) => {
                        setBirthYear(val);
                        setErrorMsg('');
                      }}
                      options={yearSelectOptions}
                      placeholder="ปีเกิด"
                      className="w-full"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Section 2: Unlock Duration (Theme-style animated LayoutGroup outline + check + interactive shimmer) */}
            <fieldset className="flex flex-col gap-2">
              <legend className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1] mb-1">
                ระยะเวลาการเปิดแสดงผลบนอุปกรณ์นี้
              </legend>
              <LayoutGroup id={durationGroupName}>
                <div className="isolate flex flex-col gap-2">
                  {DURATION_OPTIONS.map(({ id, title, badge, description, icon: Icon }) => {
                    const selected = duration === id;
                    return (
                      <label key={id} className="relative block cursor-pointer">
                        <input
                          type="radio"
                          name={durationGroupName}
                          value={id}
                          checked={selected}
                          onChange={() => {
                            setHasSwitchedDuration(true);
                            setDuration(id);
                          }}
                          className="peer sr-only"
                        />
                        <span
                          className={`relative flex items-start gap-2.5 sm:gap-3 overflow-hidden rounded-2xl border border-[#E8E2D9] p-2.5 sm:p-3 transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#FF7A00] motion-reduce:transition-none dark:border-white/10 ${
                            selected
                              ? 'bg-[#FFF8F0] dark:bg-[#28211B]'
                              : 'bg-[#FCFAF7] hover:border-[#BEB3A4] dark:bg-[#1E1E1E] dark:hover:border-white/30'
                          }`}
                        >
                          {!reduceMotion && hasSwitchedDuration && (
                            <motion.span
                              aria-hidden="true"
                              initial={false}
                              animate={
                                selected
                                  ? { x: ['-120%', '240%'], opacity: [0, 0.35, 0] }
                                  : { x: '-120%', opacity: 0 }
                              }
                              transition={{ duration: selected ? 0.55 : 0, ease: 'easeOut' }}
                              className="pointer-events-none absolute inset-y-0 -left-1/4 w-2/5 motion-reduce:hidden"
                            >
                              <span className="block h-full w-full -skew-x-12 bg-gradient-to-r from-transparent via-[#FFDAB0]/70 to-transparent" />
                            </motion.span>
                          )}

                          <span
                            className={`relative z-10 w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                              selected
                                ? 'bg-[#FF7A00]/15 text-[#C55700] dark:text-[#FF963D]'
                                : 'bg-[#F0ECE4] dark:bg-white/10 text-[#6F665D] dark:text-[#AAAAAA]'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                          </span>

                          <span className="relative z-10 flex-1 min-w-0">
                            <span className="flex items-center gap-2">
                              <span className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1]">
                                {title}
                              </span>
                              {badge && (
                                <span className="px-1.5 py-0.5 rounded-md bg-[#FF7A00]/15 text-[#B34E00] dark:text-[#FFA24D] text-[10px] font-bold">
                                  {badge}
                                </span>
                              )}
                            </span>
                            <span className="block text-[11px] text-[#6F665D] dark:text-[#AAAAAA] mt-0.5 leading-relaxed">
                              {description}
                            </span>
                          </span>

                          <span className="relative z-10 mt-1 grid size-5 shrink-0 place-items-center">
                            <span
                              aria-hidden="true"
                              className="size-5 rounded-full border border-[#CFC5B8] dark:border-white/25"
                            />
                            {selected && (
                              <motion.span
                                aria-hidden="true"
                                layoutId={reduceMotion ? undefined : 'mature-duration-check'}
                                transition={{ layout: SELECTION_SPRING }}
                                className="absolute inset-0 grid place-items-center rounded-full bg-[#B34E00] text-white motion-reduce:transform-none! dark:bg-[#FF963D] dark:text-[#231305]"
                              >
                                <Check className="size-3.5" strokeWidth={2.5} />
                              </motion.span>
                            )}
                          </span>
                        </span>

                        {selected && (
                          <motion.span
                            aria-hidden="true"
                            layoutId={reduceMotion ? undefined : 'mature-duration-outline'}
                            transition={{ layout: SELECTION_SPRING }}
                            className="pointer-events-none absolute inset-0 z-10 rounded-2xl border border-[#C55700] shadow-[0_0_18px_#FF7A001C] motion-reduce:transform-none! dark:border-[#FF963D] dark:shadow-[0_0_18px_#FF7A0026]"
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
              </LayoutGroup>
            </fieldset>

            {/* Section 3: Explicit Consent Checkbox */}
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#FBF9F5] dark:bg-white/[0.03] border border-[#EFECE6] dark:border-white/10 cursor-pointer">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => {
                  setAcceptedTerms(e.target.checked);
                  setErrorMsg('');
                }}
                className="mt-0.5 w-4 h-4 rounded accent-[#FF7A00] cursor-pointer shrink-0"
              />
              <span className="text-[11px] sm:text-xs text-[#3A352F] dark:text-[#CCCCCC] leading-relaxed">
                {isOnlyTarget
                  ? isAgeVerified
                    ? 'ฉันเข้าใจว่าฟีดบนอุปกรณ์นี้จะแสดงเฉพาะเนื้อหาจำกัดอายุ 18+ เท่านั้น (สามารถกดซ่อนกลับได้ทันทีทุกเมื่อ)'
                    : 'ฉันยืนยันว่ามีอายุครบ 18 ปีบริบูรณ์ขึ้นไป และเข้าใจว่าฟีดบนอุปกรณ์นี้จะแสดงเฉพาะเนื้อหาจำกัดอายุ 18+ เท่านั้น'
                  : isAgeVerified
                    ? 'ฉันเข้าใจว่าเนื้อหาจำกัดอายุ 18+ จะปรากฏปนในหน้าแรก ผลการค้นหา และรายการแนะนำบนอุปกรณ์นี้ (สามารถกดซ่อนกลับได้ทันทีทุกเมื่อ)'
                    : 'ฉันยืนยันว่ามีอายุครบ 18 ปีบริบูรณ์ขึ้นไป และเข้าใจว่าเนื้อหาจำกัดอายุจะปรากฏปนในหน้าแรก ผลการค้นหา และรายการแนะนำ'}
              </span>
            </label>

            {/* Error banner */}
            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>

          {/* Pinned Footer Actions (always reachable on mobile & desktop) */}
          <div
            className={`shrink-0 border-t border-[#F5F2EB] dark:border-white/10 bg-white dark:bg-[#181818] ${
              isMobile
                ? 'grid grid-cols-2 gap-2.5 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]'
                : 'flex items-center justify-end gap-2.5 px-6 py-4 rounded-b-3xl'
            }`}
          >
            <button
              type="button"
              disabled={submitting}
              onClick={requestClose}
              className="px-4 py-2.5 rounded-xl bg-[#F5F2EB] dark:bg-white/10 hover:bg-[#EFECE6] dark:hover:bg-white/15 text-[#212529] dark:text-[#F1F1F1] text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="px-4 py-2.5 rounded-xl bg-[#FF7A00] hover:bg-[#E56E00] disabled:bg-[#FF7A00]/40 disabled:cursor-not-allowed text-white text-xs font-bold transition cursor-pointer flex items-center justify-center gap-2 shadow-sm"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>ยืนยันและเปิดแสดงผล</span>
            </button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}

const subscribeNoop = () => () => {};
const getClientBody = () => (typeof document !== 'undefined' ? document.body : null);
const getServerBody = () => null;

export default function MatureContentModal({
  isOpen,
  targetMode,
  currentDuration = null,
  isAgeVerified = false,
  onClose,
  onConfirm,
}) {
  const portalTarget = useSyncExternalStore(subscribeNoop, getClientBody, getServerBody);

  // Manage body scroll lock strictly on the outer `isOpen` flag so AnimatePresence exit/remount can never leave overflow:hidden behind
  useEffect(() => {
    if (!isOpen) return undefined;
    return acquireBodyScrollLock();
  }, [isOpen]);

  if (!portalTarget) return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <MatureContentModalDialog
          key="mature-content-dialog"
          targetMode={targetMode}
          currentDuration={currentDuration}
          isAgeVerified={isAgeVerified}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      )}
    </AnimatePresence>,
    portalTarget
  );
}
