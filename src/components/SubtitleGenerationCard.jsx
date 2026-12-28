'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  HardDrive,
  Loader2,
  PauseCircle,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { formatSubtitleClock, formatThaiCountdown, subtitleProgress } from '@/lib/subtitleCheckpoint.mjs';

const PHASE_LABELS = {
  audio: 'เตรียมและสกัดเสียง',
  asr: 'ถอดเสียงต้นฉบับ',
  recovery: 'ตรวจเสียงพูดที่ยังไม่มีซับ',
  translate: 'แปลเป็นภาษาไทย',
  upload: 'อัปโหลดไฟล์ซับ',
  done: 'เสร็จสมบูรณ์',
};

const TONES = {
  running: {
    tile: 'bg-[#FF7A00]/12 text-[#FF7A00]',
    ring: 'border-[#FF7A00]/25',
    bg: 'bg-[#FFF8F2] dark:bg-[#FF7A00]/[0.05]',
    bar: 'bg-gradient-to-r from-[#FF7A00] to-[#FFA24D]',
  },
  paused: {
    tile: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    ring: 'border-amber-500/30',
    bg: 'bg-amber-500/[0.06] dark:bg-amber-500/[0.07]',
    bar: 'bg-gradient-to-r from-amber-500 to-amber-400',
  },
  failed: {
    tile: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
    ring: 'border-rose-500/30',
    bg: 'bg-rose-500/[0.05] dark:bg-rose-500/[0.07]',
    bar: 'bg-gradient-to-r from-rose-500 to-rose-400',
  },
  cancelled: {
    tile: 'bg-[#EFECE6] text-[#6C655D] dark:bg-white/10 dark:text-zinc-300',
    ring: 'border-[#EFECE6] dark:border-white/10',
    bg: 'bg-[#F4F0E8]/70 dark:bg-[#222222]/70',
    bar: 'bg-gradient-to-r from-[#FF7A00] to-[#FFA24D]',
  },
};

function formatThaiDateTime(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function InfoTile({ icon, label, children, className = '' }) {
  return (
    <div
      className={`rounded-xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 px-3 py-2.5 flex items-center gap-2.5 min-w-0 ${className}`}
    >
      <span className="shrink-0">{icon}</span>
      <div className="min-w-0">
        <div className="text-[10px] text-[#8C857B] dark:text-[#9A9A9A]">{label}</div>
        <div className="text-xs font-semibold text-[#212529] dark:text-[#F1F1F1] truncate">{children}</div>
      </div>
    </div>
  );
}

function ProgressBlock({ completedChunks, totalChunks, completedDurationSec, totalDurationSec, cuesCount, pct, tone, note, meta }) {
  const recovery = meta?.phase === 'recovery';
  const translating = meta?.phase === 'translate';
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] tabular-nums">
        <span className="font-semibold text-[#212529] dark:text-[#F1F1F1]">
          {completedChunks}/{totalChunks} {translating ? 'คิว' : 'ช่วง'}
          <span className="ml-1.5 font-mono text-[#FF7A00]">{pct}%</span>
        </span>
        <span className="font-mono text-[#8C857B] dark:text-[#9A9A9A]">
          {translating ? `แปลครบ ${meta.translatedBatches || 0}/${meta.translationBatches || 0} ชุด`
            : recovery ? `ยืนยันเพิ่ม ${meta.recoveredCount || 0} คิว${meta.recoveryDeferred ? ' · ผลไม่ครบ '+meta.recoveryDeferred+' ช่วง' : ''}` : <>
            {formatSubtitleClock(completedDurationSec)} / {formatSubtitleClock(totalDurationSec)}
            {cuesCount > 0 ? ` • ${cuesCount.toLocaleString('th-TH')} ประโยค` : ''}
          </>}
        </span>
      </div>
      <div className="w-full h-2 rounded-full bg-[#EFECE6] dark:bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${tone.bar}`}
          style={{ width: `${Math.max(pct, completedChunks > 0 ? 3 : 0)}%` }}
        />
      </div>
      {note}
    </div>
  );
}

export default function SubtitleGenerationCard({
  subtitleStatus = 'waiting',
  audioStatus = 'waiting',
  subtitleMeta = null,
  workerDetail = '',
  cancelUrl = '',
  isDispatching = false,
  onResume = null,
  onRestartFresh = null,
}) {
  const [cancelState, setCancelState] = useState('idle');
  const [cancelError, setCancelError] = useState('');
  const [nowMs, setNowMs] = useState(null);

  const issue = subtitleMeta?.issue || null;
  const retryAvailableAt = issue?.retryAvailableAt || null;

  useEffect(() => {
    if (!retryAvailableAt) return undefined;
    const syncNow = () => setNowMs(Date.now());
    const initTimer = setTimeout(syncNow, 0);
    const interval = setInterval(syncNow, 30000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(interval);
    };
  }, [retryAvailableAt]);

  const isRunning =
    isDispatching ||
    audioStatus === 'extracting' ||
    subtitleStatus === 'extracting' ||
    subtitleStatus === 'processing';
  const isPausedQuota = !isRunning && subtitleStatus === 'paused_quota';
  const isFailed = !isRunning && subtitleStatus === 'failed';
  const isCancelled = !isRunning && subtitleStatus === 'cancelled';

  if (!isRunning && !isPausedQuota && !isFailed && !isCancelled) {
    return null;
  }

  const recovery = subtitleMeta?.phase === 'recovery';
  const translating = subtitleMeta?.phase === 'translate';
  const { done: completedChunks, total: totalChunks } = subtitleProgress(subtitleMeta);
  const completedDurationSec = Number(subtitleMeta?.completedDurationSec || 0);
  const totalDurationSec = Number(subtitleMeta?.totalDurationSec || 0);
  const cuesCount = Number(subtitleMeta?.cuesCount || 0);
  const hasCheckpoint = Boolean(subtitleMeta?.hasCheckpoint);
  const blocked = issue?.code === 'CHECKPOINT_INCOMPATIBLE' || issue?.code === 'NO_SPEECH';
  const canRestart = hasCheckpoint || blocked;
  const pct = totalChunks > 0 ? Math.min(100, Math.round((completedChunks / totalChunks) * 100)) : 0;
  const allAsrDone = totalChunks > 0 && completedChunks >= totalChunks;
  const nextChunkIndex =
    Number(subtitleMeta?.nextChunkIndex || 0) ||
    (totalChunks > 0 && completedChunks < totalChunks ? completedChunks + 1 : 1);
  const remainingChunks = Math.max(0, totalChunks - completedChunks);
  const phaseLabel = PHASE_LABELS[subtitleMeta?.phase] || 'กำลังประมวลผล';

  let remainingSec = null;
  let quotaResetPassed = false;
  if (retryAvailableAt && nowMs !== null) {
    const targetMs = Date.parse(retryAvailableAt);
    if (Number.isFinite(targetMs)) {
      const diffSec = Math.ceil((targetMs - nowMs) / 1000);
      remainingSec = Math.max(0, diffSec);
      quotaResetPassed = diffSec <= 0;
    }
  } else if (issue?.retryAfterSec > 0) {
    remainingSec = Number(issue.retryAfterSec);
  }

  const cancelRun = async () => {
    if (!cancelUrl) return;
    setCancelState('pending');
    setCancelError('');
    try {
      const response = await fetch(cancelUrl, { method: 'POST' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'ยกเลิกงานซับไม่สำเร็จ');
      setCancelState('requested');
    } catch (error) {
      setCancelError(error.message);
      setCancelState('idle');
    }
  };

  const handleRestartFresh = () => {
    if (!onRestartFresh) return;
    if (
      canRestart &&
      !confirm(
        'เริ่มถอดเสียงใหม่ตั้งแต่ช่วงแรกใช่ไหม งานใหม่จะแทนที่ Checkpoint เดิมและใช้โควตาใหม่'
      )
    ) {
      return;
    }
    onRestartFresh();
  };

  const resumeButtonLabel = !hasCheckpoint ? 'ลองอีกครั้ง'
    : subtitleMeta?.phase === 'upload' ? 'บันทึกไฟล์ซับอีกครั้ง'
    : translating ? 'แปลต่อจากคำแปลที่บันทึกไว้'
    : recovery ? 'ตรวจเสียงที่เหลือต่อ'
    : allAsrDone || !totalChunks ? 'ทำต่อจาก Checkpoint'
    : `ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}`;

  // ───────────── 1. กำลังทำงาน ─────────────
  if (isRunning) {
    const tone = TONES.running;
    return (
      <div className={`rounded-2xl border p-4 sm:p-5 space-y-3.5 ${tone.ring} ${tone.bg}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tone.tile}`}>
              <Loader2 className="w-[18px] h-[18px] animate-spin" aria-hidden="true" />
            </span>
            <div className="min-w-0" role="status">
              <h4 className="text-sm font-bold text-[#212529] dark:text-[#F1F1F1]">กำลังสร้างซับไตเติล</h4>
              <p className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] mt-0.5">
                ขั้นตอน: {phaseLabel}
                {subtitleMeta?.model ? ` • ${subtitleMeta.model}` : ''}
              </p>
            </div>
          </div>
          {subtitleMeta?.resumedFromChunk > 0 && (
            <span className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[10px] font-semibold">
              <Sparkles className="w-3 h-3" />
              ต่อจากช่วงที่ {subtitleMeta.resumedFromChunk}
            </span>
          )}
        </div>

        {totalChunks > 0 && (
          <ProgressBlock
            completedChunks={completedChunks}
            totalChunks={totalChunks}
            completedDurationSec={completedDurationSec}
            totalDurationSec={totalDurationSec}
            cuesCount={cuesCount}
            pct={pct}
            tone={tone}
            meta={subtitleMeta}
            note={
              hasCheckpoint && subtitleMeta?.phase !== 'recovery' ? (
                <p className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                  <HardDrive className="w-3 h-3" />
                  แสดงความคืบหน้าที่ OneDrive ยืนยันแล้ว
                </p>
              ) : null
            }
          />
        )}

        {workerDetail && (
          <div className="flex items-start gap-2 rounded-xl bg-white/70 dark:bg-black/20 border border-[#EFECE6] dark:border-white/10 px-3 py-2">
            <Terminal className="w-3.5 h-3.5 text-[#FF7A00] shrink-0 mt-0.5" />
            <p className="text-[11px] text-[#5C544B] dark:text-[#CCCCCC] font-mono leading-relaxed break-words">
              {workerDetail}
            </p>
          </div>
        )}

        {cancelUrl && (
          <button
            type="button"
            onClick={cancelRun}
            disabled={cancelState !== 'idle'}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#181818] border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold disabled:opacity-60 transition cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
            {cancelState === 'idle' ? 'ยกเลิกการสร้างซับ' : 'กำลังยกเลิกผ่าน GitHub Actions…'}
          </button>
        )}
        {cancelError && (
          <p role="alert" className="text-xs text-rose-500">
            {cancelError}
          </p>
        )}
      </div>
    );
  }

  // ───────────── 2. พักโควตา / ล้มเหลว / ยกเลิก ─────────────
  const variant = isPausedQuota ? 'paused' : isFailed ? 'failed' : 'cancelled';
  const tone = TONES[variant];
  const Icon = isPausedQuota ? PauseCircle : isFailed ? AlertTriangle : XCircle;

  const displayTitle =
    issue?.title ||
    (isPausedQuota
      ? 'พักงานซับชั่วคราว — โควตา API เต็ม'
      : isFailed
        ? 'สร้างซับไตเติลไม่สำเร็จ'
        : 'งานสร้างซับถูกยกเลิกหรือหมดเวลา');
  const displayDetail =
    issue?.detail ||
    (isCancelled
          ? 'งานก่อนหน้าถูกยกเลิกหรือหมดเวลา เมื่อทำต่อระบบจะตรวจ Checkpoint ก่อนเรียก AI'
      : 'เกิดข้อผิดพลาดระหว่างสร้างซับไตเติล ดูรายละเอียดใน Log ด้านล่างแล้วสั่งลองใหม่ได้เลย');
  const resetTimeText = formatThaiDateTime(retryAvailableAt);
  const showLastLog = Boolean(workerDetail) && !issue;

  return (
    <div role="alert" className={`rounded-2xl border p-4 sm:p-5 space-y-3.5 ${tone.ring} ${tone.bg}`}>
      <div className="flex items-start gap-3">
        <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tone.tile}`}>
          <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-sm font-bold text-[#212529] dark:text-[#F1F1F1]">{displayTitle}</h4>
            {issue?.code && (
              <span className="px-1.5 py-0.5 rounded-md bg-black/5 dark:bg-white/10 text-[10px] font-mono font-semibold text-[#5C544B] dark:text-zinc-300">
                {issue.code}
              </span>
            )}
            {issue?.httpStatus ? (
              <span className="px-1.5 py-0.5 rounded-md bg-black/5 dark:bg-white/10 text-[10px] font-mono font-semibold text-[#5C544B] dark:text-zinc-300">
                HTTP {issue.httpStatus}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-[#6C655D] dark:text-[#B0B0B0] leading-relaxed break-words">{displayDetail}</p>
        </div>
      </div>

      {(issue?.model || subtitleMeta?.model || issue?.failedChunkIndex || retryAvailableAt || remainingSec != null) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {(issue?.model || subtitleMeta?.model) && (
            <InfoTile icon={<Cpu className="w-4 h-4 text-[#FF7A00]" />} label="โมเดล">
              <span className="font-mono">{issue?.model || subtitleMeta?.model}</span>
            </InfoTile>
          )}
          {issue?.failedChunkIndex && totalChunks > 0 && (
            <InfoTile icon={<AlertTriangle className="w-4 h-4 text-amber-500" />} label="จุดที่หยุด">
              <span className="font-mono">
                ช่วง {issue.failedChunkIndex}/{totalChunks}
                {issue.failedRange ? ` (${issue.failedRange})` : ''}
              </span>
            </InfoTile>
          )}
          {(retryAvailableAt || remainingSec != null) && (
            <InfoTile
              className="sm:col-span-2"
              icon={
                quotaResetPassed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )
              }
              label="โควตารีเซ็ตโดยประมาณ"
            >
              {quotaResetPassed ? (
                <span className="text-emerald-600 dark:text-emerald-400">ครบเวลารอแล้ว — กดทำต่อได้เลย</span>
              ) : (
                <>
                  {resetTimeText ? `${resetTimeText} น. ` : ''}
                  {remainingSec > 0 ? (
                    <span className="font-mono text-amber-600 dark:text-amber-300">
                      (อีก ~{formatThaiCountdown(remainingSec)})
                    </span>
                  ) : null}
                </>
              )}
            </InfoTile>
          )}
        </div>
      )}

      {totalChunks > 0 && hasCheckpoint && (
        <div className="rounded-xl bg-white dark:bg-[#181818] border border-emerald-500/25 p-3 space-y-2">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
            <HardDrive className="w-3.5 h-3.5" />
            {phaseLabel} · บันทึกความคืบหน้าไว้บน OneDrive แล้ว
          </div>
          <ProgressBlock
            completedChunks={completedChunks}
            totalChunks={totalChunks}
            completedDurationSec={completedDurationSec}
            totalDurationSec={totalDurationSec}
            cuesCount={cuesCount}
            pct={pct}
            tone={tone}
            meta={subtitleMeta}
            note={
              remainingChunks > 0 && !blocked ? (
                <p className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A]">
                  เหลือ {remainingChunks} {translating ? 'คิว' : 'ช่วง'} ในขั้น{phaseLabel}
                </p>
              ) : null
            }
          />
        </div>
      )}

      {issue?.recommendedAction && (
        <p className="text-xs text-[#5C544B] dark:text-[#CCCCCC] leading-relaxed rounded-xl bg-white/70 dark:bg-black/20 border border-[#EFECE6] dark:border-white/10 px-3 py-2">
          <span className="font-semibold text-[#212529] dark:text-white">แนะนำ: </span>
          {issue.recommendedAction}
        </p>
      )}

      {showLastLog && (
        <div className="flex items-start gap-2 text-[11px] text-[#8C857B] dark:text-[#9A9A9A]">
          <Terminal className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">
            บันทึกล่าสุดก่อนหยุด: <span className="font-mono">{workerDetail}</span>
          </span>
        </div>
      )}

      {issue?.rawError && (
        <details className="text-[11px] text-[#8C857B] dark:text-zinc-400">
          <summary className="cursor-pointer select-none font-medium hover:text-[#212529] dark:hover:text-zinc-200">
            รายละเอียดเทคนิคจาก API
          </summary>
          <pre className="mt-1.5 p-2.5 rounded-xl bg-[#141416] text-zinc-300 font-mono text-[10px] whitespace-pre-wrap break-all border border-white/10">
            {issue.rawError}
          </pre>
        </details>
      )}

      {(onResume || (onRestartFresh && canRestart)) && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {onResume && !blocked && (
            <button
              type="button"
              onClick={onResume}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl brand-action text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{resumeButtonLabel}</span>
            </button>
          )}
          {onRestartFresh && canRestart && (
            <button
              type="button"
              onClick={handleRestartFresh}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#181818] hover:bg-[#F4F0E8] dark:hover:bg-[#222222] border border-[#EFECE6] dark:border-white/10 text-[#212529] dark:text-[#F1F1F1] text-xs font-semibold transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#FF7A00]" />
              <span>เริ่มถอดเสียงใหม่ตั้งแต่ต้น</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
