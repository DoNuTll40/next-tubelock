'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Flame,
  LockKeyhole,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  formatMatureUnlockSummary,
  MATURE_MODES,
  MATURE_UNLOCK_DURATIONS,
  saveMatureDisplayPreference,
} from '@/lib/posterPreference';
import { useMaturePreference } from '@/lib/usePosterPreference';
import { useSession } from '@/context/SessionContext';
import SettingCard from '@/components/ui/SettingCard';
import SettingRow from '@/components/ui/SettingRow';
import MatureContentModal from '@/components/settings/MatureContentModal';

const selectionSpring = { type: 'spring', stiffness: 430, damping: 34 };

const MATURE_MODE_OPTIONS = [
  {
    id: MATURE_MODES.HIDDEN,
    title: 'ซ่อนจากฟีด',
    shortTitle: 'ซ่อนจากฟีด',
    summary: 'คัดเนื้อหา 18+ ออกจากหน้าแรก ค้นหา แฮชแท็ก ช่อง และคลิปแนะนำทั้งหมด (ค่าเริ่มต้น)',
    icon: ShieldCheck,
  },
  {
    id: MATURE_MODES.MASKED,
    title: 'แสดงแบบบังปก',
    shortTitle: 'บังภาพปก',
    summary: 'แสดงปนในฟีดได้ แต่ยังคงหน้ากาก 18+ ไว้และกดเปิดภาพปกทีละคลิปได้',
    icon: LockKeyhole,
  },
  {
    id: MATURE_MODES.VISIBLE,
    title: 'แสดงเต็มรูปแบบ',
    shortTitle: 'แสดงเต็ม',
    summary: 'แสดงปนในฟีดและเปิดภาพปกจริงของคลิป 18+ โดยอัตโนมัติในทุกหน้า',
    icon: Eye,
  },
  {
    id: MATURE_MODES.ONLY,
    title: 'เฉพาะฟีด 18+',
    shortTitle: 'เฉพาะ 18+',
    summary: 'แสดงเฉพาะวิดีโอ 18+ อย่างเดียวในหน้าแรก ค้นหา แฮชแท็ก ช่อง และคลิปแนะนำ พร้อมเปิดภาพปกอัตโนมัติ',
    icon: Flame,
  },
];

function MatureFeedPreview({ mode }) {
  const isOnlyMode = mode === MATURE_MODES.ONLY;
  return (
    <span className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F3EB] dark:bg-[#151515]">
      {/* Mini navbar bar (matches GeneralSection PreviewWindow proportions on mobile & desktop) */}
      <span className="flex h-4 shrink-0 items-center justify-between gap-1 bg-white px-1.5 sm:h-6 sm:gap-2 sm:px-2.5 dark:bg-[#262626]">
        <span className={`h-1.5 w-2 shrink-0 rounded-sm sm:h-2.5 sm:w-3.5 ${isOnlyMode ? 'bg-rose-500' : 'bg-[#FF7A00]'}`} />
        <span className="h-1.5 w-2/5 rounded-full bg-[#DBD4C9] dark:bg-[#414141]" />
        <span className="hidden size-2 shrink-0 rounded-full bg-[#DBD4C9] sm:block dark:bg-[#414141]" />
      </span>

      {/* Mini feed grid: 2 cards on mobile (crisp at h-14), 2x2 on desktop (h-24) */}
      <span className="grid min-h-0 flex-1 grid-cols-2 gap-1 p-1.5 sm:gap-1.5 sm:p-2">
        {[0, 1, 2, 3].map((slot) => {
          const isSecondRow = slot >= 2;
          const isMatureSlot =
            isOnlyMode || (slot === 1 && mode !== MATURE_MODES.HIDDEN);
          const rowVisibility = isSecondRow ? 'hidden sm:flex' : 'flex';

          if (isMatureSlot && mode === MATURE_MODES.MASKED) {
            return (
              <span key={slot} className={`${rowVisibility} min-w-0 flex-col gap-1`}>
                <span className="relative flex min-h-3 flex-1 items-center justify-center rounded-sm sm:rounded-md border border-[#FF7A00]/40 bg-gradient-to-br from-[#472912] to-[#1D140E]">
                  <LockKeyhole className="size-2.5 sm:size-3 text-[#FF963D]" />
                </span>
                <span className="h-1 w-4/5 rounded-full bg-[#D2C9BC] dark:bg-[#414141]" />
              </span>
            );
          }

          if (isMatureSlot && (mode === MATURE_MODES.VISIBLE || isOnlyMode)) {
            return (
              <span key={slot} className={`${rowVisibility} min-w-0 flex-col gap-1`}>
                <span className="relative flex min-h-3 flex-1 items-end justify-end rounded-sm sm:rounded-md bg-gradient-to-br from-[#F2A679] via-[#D96B43] to-[#6E2C2C] p-0.5 dark:from-[#9E4927] dark:via-[#6E2D24] dark:to-[#2B1717]">
                  <span className="rounded px-0.5 sm:px-1 text-[5px] sm:text-[6px] leading-tight font-bold bg-rose-600 text-white">
                    18+
                  </span>
                </span>
                <span className="h-1 w-4/5 rounded-full bg-[#D2C9BC] dark:bg-[#414141]" />
              </span>
            );
          }

          return (
            <span key={slot} className={`${rowVisibility} min-w-0 flex-col gap-1`}>
              <span className="min-h-3 flex-1 rounded-sm sm:rounded-md bg-[#E8DED0] dark:bg-[#373737]" />
              <span className="h-1 w-4/5 rounded-full bg-[#DBD4C9] dark:bg-[#414141]" />
            </span>
          );
        })}
      </span>
    </span>
  );
}

export default function SystemSection({
  isAgeVerified = false,
  onVerifyAge,
  handleClearHistory,
  handleFactoryReset,
  showHeading = true,
}) {
  const isLoggedIn = Boolean(useSession());
  const groupId = useId();
  const reduceMotion = useReducedMotion();
  const maturePref = useMaturePreference();

  const [pendingMode, setPendingMode] = useState(null);
  const currentMode = isLoggedIn ? maturePref.mode : MATURE_MODES.HIDDEN;
  const activeOption =
    MATURE_MODE_OPTIONS.find((opt) => opt.id === currentMode) || MATURE_MODE_OPTIONS[0];

  const handleSelectMode = (nextMode) => {
    if (!isLoggedIn) return;
    if (nextMode === currentMode) return;

    // Making visibility MORE restrictive applies immediately with 1 click (no confirmation needed).
    if (nextMode === MATURE_MODES.HIDDEN) {
      saveMatureDisplayPreference(MATURE_MODES.HIDDEN);
      return;
    }

    const alreadyUnlockedFullCovers =
      currentMode === MATURE_MODES.VISIBLE || currentMode === MATURE_MODES.ONLY;

    if (
      alreadyUnlockedFullCovers &&
      (nextMode === MATURE_MODES.MASKED ||
        nextMode === MATURE_MODES.VISIBLE ||
        nextMode === MATURE_MODES.ONLY)
    ) {
      saveMatureDisplayPreference(
        nextMode,
        maturePref.duration || MATURE_UNLOCK_DURATIONS.SESSION,
        { expiresAt: maturePref.expiresAt }
      );
      return;
    }

    // Unlocking into feed (hidden -> masked/visible/only) or revealing covers (masked -> visible/only) requires confirmation.
    setPendingMode(nextMode);
  };

  const handleConfirmUnlock = async ({ mode, duration, ageVerification }) => {
    if (!isAgeVerified) {
      if (!onVerifyAge) {
        return { ok: false, error: 'ไม่สามารถเชื่อมต่อระบบยืนยันอายุได้' };
      }
      const res = await onVerifyAge(ageVerification);
      if (!res?.ok) {
        return res;
      }
    }

    saveMatureDisplayPreference(mode, duration);
    return { ok: true };
  };

  const unlockSummary = formatMatureUnlockSummary(maturePref, maturePref.nowMs);

  return (
    <div className="flex flex-col gap-6 animate-fadeIn px-4 pb-8 sm:pb-0">
      {showHeading && (
        <div className="pb-2 border-b border-[#EFECE6] dark:border-white/10">
          <h2 className="text-xl font-bold text-[#212529] dark:text-[#F1F1F1]">
            ความเป็นส่วนตัวและความปลอดภัย
          </h2>
          <p className="text-xs text-[#8C857B] dark:text-[#AAAAAA] mt-1">
            ควบคุมการแสดงผลเนื้อหาจำกัดอายุ 18+ บนฟีด จัดการประวัติการรับชม และข้อมูลแคชในเครื่อง
          </p>
        </div>
      )}

      {/* Content Safety & 18+ Feed Mode Card (mirrors GeneralSection Theme Card layout on mobile & desktop) */}
      <SettingCard
        title="การแสดงเนื้อหา 18+ ในฟีด (Content Safety)"
        subtitle="เลือกว่าจะคัดวิดีโอเรตผู้ใหญ่ออกจากหน้าแรก ค้นหา และคลิปแนะนำ หรืออนุญาตให้แสดงบนอุปกรณ์นี้"
      >
        <fieldset className="min-w-0 p-3 sm:p-5" disabled={!isLoggedIn}>
          <legend className="sr-only">เลือกโหมดการแสดงผลเนื้อหาจำกัดอายุ 18+</legend>
          <LayoutGroup id={groupId}>
            <div className="isolate grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
              {MATURE_MODE_OPTIONS.map(({ id, title, shortTitle, icon: Icon }) => {
                const selected = currentMode === id;
                const lockedForGuest = !isLoggedIn && id !== MATURE_MODES.HIDDEN;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={lockedForGuest}
                    onClick={() => handleSelectMode(id)}
                    className={`relative block min-w-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF7A00] rounded-xl ${
                      lockedForGuest ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'
                    }`}
                  >
                    <span
                      className={`flex h-full flex-col gap-2 rounded-xl border border-[#E8E2D9] p-1.5 transition-colors motion-reduce:transition-none sm:gap-3 sm:p-2.5 dark:border-white/10 ${
                        selected
                          ? 'bg-[#FFF8F0] dark:bg-[#28211B]'
                          : 'bg-[#FCFAF7] hover:border-[#BEB3A4] dark:bg-[#1E1E1E] dark:hover:border-white/30'
                      }`}
                    >
                      {selected && (
                        <motion.span
                          aria-hidden="true"
                          layoutId={reduceMotion ? undefined : 'mature-mode-outline'}
                          transition={{ layout: selectionSpring }}
                          className="pointer-events-none absolute inset-0 z-10 rounded-xl border border-[#C55700] shadow-[0_0_18px_#FF7A001C] motion-reduce:transform-none! dark:border-[#FF963D] dark:shadow-[0_0_18px_#FF7A0026]"
                        />
                      )}

                      {/* Mini Feed Preview + Theme-style shimmer sweep */}
                      <span
                        aria-hidden="true"
                        className="relative flex h-14 overflow-hidden rounded-md border border-black/10 sm:h-24 sm:rounded-lg dark:border-white/10"
                      >
                        <MatureFeedPreview mode={id} />
                        {!reduceMotion && (
                          <motion.span
                            initial={false}
                            animate={
                              selected
                                ? { x: ['-120%', '240%'], opacity: [0, 0.72, 0] }
                                : { x: '-120%', opacity: 0 }
                            }
                            transition={{ duration: selected ? 0.55 : 0, ease: 'easeOut' }}
                            className="pointer-events-none absolute inset-y-0 -left-1/4 w-3/5 motion-reduce:hidden"
                          >
                            <span className="block h-full w-full -skew-x-12 bg-gradient-to-r from-transparent via-[#FFDAB0]/80 to-transparent" />
                          </motion.span>
                        )}
                      </span>

                      {/* Compact mobile label + desktop icon/title/checkmark (exact GeneralSection parity) */}
                      <span className="flex min-h-6 items-center justify-center gap-2 pb-0.5 text-center sm:justify-start sm:px-1 sm:text-left">
                        <Icon
                          aria-hidden="true"
                          className={`hidden size-4 shrink-0 sm:block ${
                            selected
                              ? 'text-[#C55700] dark:text-[#FF963D]'
                              : 'text-[#756C62] dark:text-[#AEAAA4]'
                          }`}
                        />
                        <span className="text-[11px] font-semibold text-[#212529] sm:flex-1 sm:text-xs xl:text-[13px] dark:text-[#F1F1F1] leading-tight">
                          <span className="sm:hidden">{shortTitle}</span>
                          <span className="hidden sm:inline">{title}</span>
                        </span>
                        {selected && (
                          <motion.span
                            aria-hidden="true"
                            layoutId={reduceMotion ? undefined : 'mature-mode-check'}
                            transition={{ layout: selectionSpring }}
                            className="absolute top-2 right-2 z-20 grid size-4 shrink-0 place-items-center rounded-full bg-[#B34E00] text-white motion-reduce:transform-none! sm:relative sm:inset-auto sm:size-5 dark:bg-[#FF963D] dark:text-[#231305]"
                          >
                            <Check className="size-3 sm:size-3.5" strokeWidth={2.5} />
                          </motion.span>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </LayoutGroup>

          {/* Live active mode description (matches GeneralSection caption under cards) */}
          <p aria-live="polite" className="mt-3 text-xs leading-relaxed text-[#6F665D] dark:text-[#B7B0A8]">
            <strong className="font-semibold text-[#3A352F] dark:text-[#F1F1F1]">
              {activeOption.title}
            </strong>
            {' · '}
            {activeOption.summary}
          </p>
        </fieldset>

        {/* Contextual Live Status Footer (rounded-b-2xl matches SettingCard corners) */}
        {!isLoggedIn ? (
          <div className="p-3.5 sm:px-5 rounded-b-2xl bg-[#FFF8F2] dark:bg-[#FF7A00]/10 border-t border-[#EFECE6] dark:border-white/10 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <span className="flex items-center gap-2 text-[#6F665D] dark:text-[#CCCCCC]">
              <LockKeyhole className="w-4 h-4 text-[#FF7A00] shrink-0" />
              <span>ผู้ชมที่ยังไม่เข้าสู่ระบบจะถูกซ่อนเนื้อหา 18+ ออกจากฟีดทั้งหมดโดยอัตโนมัติ</span>
            </span>
            <Link
              href="/login?from=%2Fsettings%3Fsystem"
              className="px-3 py-1.5 rounded-lg bg-[#FF7A00] hover:bg-[#E56E00] text-white font-semibold transition"
            >
              เข้าสู่ระบบ
            </Link>
          </div>
        ) : maturePref.showInFeed ? (
          <div className="p-3.5 sm:px-5 rounded-b-2xl bg-[#FFF8F2] dark:bg-[#FF7A00]/10 border-t border-[#EFECE6] dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-[#6F665D] dark:text-[#E5DED6] min-w-0">
              <Clock className="w-4 h-4 text-[#FF7A00] shrink-0" />
              <span className="leading-relaxed">
                เปิดแสดงผลบนอุปกรณ์นี้ ·{' '}
                <strong className="font-bold text-[#212529] dark:text-[#F1F1F1]">
                  {unlockSummary}
                </strong>
              </span>
            </div>
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingMode(currentMode)}
                className="px-3 py-2 sm:py-1.5 rounded-xl sm:rounded-lg bg-white dark:bg-white/10 hover:bg-[#F5F2EB] dark:hover:bg-white/15 border border-[#E5DFD5] dark:border-white/10 text-[#212529] dark:text-[#F1F1F1] font-semibold transition cursor-pointer text-center"
              >
                เปลี่ยนระยะเวลา
              </button>
              <button
                type="button"
                onClick={() => saveMatureDisplayPreference(MATURE_MODES.HIDDEN)}
                className="px-3 py-2 sm:py-1.5 rounded-xl sm:rounded-lg bg-[#212529] dark:bg-[#F1F1F1] hover:opacity-90 text-white dark:text-[#0F0F0F] font-semibold transition cursor-pointer flex items-center justify-center gap-1.5"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>ซ่อนทันที</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="p-3.5 sm:px-5 rounded-b-2xl bg-[#FBF9F5] dark:bg-white/[0.02] border-t border-[#EFECE6] dark:border-white/10 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <span className="flex items-start gap-2 text-[#6F665D] dark:text-[#B7B0A8] leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                คุณยังจัดการคลิปของตัวเองได้ปกติใน{' '}
                <Link href="/videos" className="font-semibold text-[#C55700] dark:text-[#FF963D] hover:underline">
                  คลังวิดีโอ
                </Link>
              </span>
            </span>
            {isAgeVerified && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>ยืนยันอายุ 18+ แล้ว</span>
              </span>
            )}
          </div>
        )}
      </SettingCard>

      {/* Cache & Local History Management */}
      <SettingCard title="ประวัติการรับชมและข้อมูลแคชในเครื่อง">
        <SettingRow
          title="ล้างจุดเล่นค้างในเครื่อง (Clear Local Resume)"
          description="รีเซ็ตตำแหน่งเวลาดูค้างไว้ของทุกวิดีโอในเบราว์เซอร์นี้ ให้เริ่มเล่นใหม่ตั้งแต่ 00:00"
          onClick={handleClearHistory}
          isClickable={true}
        >
          <button
            type="button"
            onClick={handleClearHistory}
            className="px-3.5 py-1.5 rounded-xl bg-[#F5F2EB] dark:bg-white/10 hover:bg-[#EFECE6] dark:hover:bg-white/15 text-[#212529] dark:text-[#F1F1F1] text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5 text-[#8C857B] dark:text-[#AAAAAA]" />
            <span>ล้างประวัติ</span>
          </button>
        </SettingRow>

        <SettingRow
          title="รีเซ็ตการตั้งค่าทั้งหมด (Factory Reset)"
          description="ล้างแคชและการตั้งค่าทั้งหมดที่บันทึกไว้ในเบราว์เซอร์นี้กลับสู่ค่าเริ่มต้น"
          onClick={handleFactoryReset}
          isClickable={true}
        >
          <button
            type="button"
            onClick={handleFactoryReset}
            className="px-3.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 border border-rose-200 dark:border-rose-900/50"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
            <span>รีเซ็ตระบบ</span>
          </button>
        </SettingRow>
      </SettingCard>

      {/* Age & Duration Confirmation Modal */}
      <MatureContentModal
        isOpen={Boolean(pendingMode)}
        targetMode={pendingMode || MATURE_MODES.MASKED}
        currentDuration={maturePref.duration}
        isAgeVerified={isAgeVerified}
        onClose={() => setPendingMode(null)}
        onConfirm={handleConfirmUnlock}
      />
    </div>
  );
}
