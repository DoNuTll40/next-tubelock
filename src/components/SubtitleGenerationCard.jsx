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
  XCircle,
} from 'lucide-react';
import { formatSubtitleClock, formatThaiCountdown } from '@/lib/subtitleCheckpoint.mjs';

const PHASE_LABELS = {
  audio: 'เตรียมและสกัดเสียง',
  asr: 'ถอดเสียงต้นฉบับ (ASR)',
  translate: 'แปลซับเป็นภาษาไทย',
  upload: 'อัปโหลดไฟล์ซับไตเติล',
  done: 'เสร็จสมบูรณ์',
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

  const completedChunks = Number(subtitleMeta?.completedChunks || 0);
  const totalChunks = Number(subtitleMeta?.totalChunks || 0);
  const completedDurationSec = Number(subtitleMeta?.completedDurationSec || 0);
  const totalDurationSec = Number(subtitleMeta?.totalDurationSec || 0);
  const cuesCount = Number(subtitleMeta?.cuesCount || 0);
  const hasCheckpoint = Boolean(subtitleMeta?.hasCheckpoint && completedChunks > 0);
  const pct = totalChunks > 0 ? Math.min(100, Math.round((completedChunks / totalChunks) * 100)) : 0;
  const allAsrDone = totalChunks > 0 && completedChunks >= totalChunks;
  const nextChunkIndex =
    Number(subtitleMeta?.nextChunkIndex || 0) ||
    (totalChunks > 0 && completedChunks < totalChunks ? completedChunks + 1 : 1);
  const remainingChunks = Math.max(0, totalChunks - completedChunks);
  const phaseLabel = PHASE_LABELS[subtitleMeta?.phase] || 'กำลังประมวลผลซับไตเติล';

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
      hasCheckpoint &&
      !confirm(
        `ต้องการล้าง Checkpoint เดิม (${completedChunks}/${totalChunks} ช่วง) แล้วเริ่มถอดเสียงใหม่ตั้งแต่ช่วงที่ 1 ใช่หรือไม่?`
      )
    ) {
      return;
    }
    onRestartFresh();
  };

  const resumeButtonLabel = hasCheckpoint
    ? allAsrDone
      ? 'ทำซับต่อ (ข้ามถอดเสียง → แปลไทยทันที)'
      : `ทำซับต่อจากช่วงที่ ${nextChunkIndex}/${totalChunks}`
    : 'สั่งสร้างซับใหม่อีกครั้ง';

  // 1. Active Running Card
  if (isRunning) {
    return (
      <div className="p-4 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="status" className="flex items-center gap-2 text-sm font-semibold text-[#212529] dark:text-[#F1F1F1]">
            <Loader2 className="h-4 w-4 animate-spin text-[#FF7A00]" aria-hidden="true" />
            <span>กำลังสร้างซับไตเติล</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded-md bg-[#FF7A00]/15 text-[#FF7A00] text-[11px] font-semibold">
              {phaseLabel}
            </span>
            {subtitleMeta?.resumedFromChunk > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold">
                สานต่อจากช่วงที่ {subtitleMeta.resumedFromChunk}
              </span>
            )}
          </div>
        </div>

        {totalChunks > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#5C544B] dark:text-[#CCCCCC]">
              <span>
                ความคืบหน้าถอดเสียง: <strong className="text-[#212529] dark:text-white">{completedChunks}/{totalChunks} ช่วง</strong> ({pct}%)
              </span>
              <span>
                {formatSubtitleClock(completedDurationSec)} / {formatSubtitleClock(totalDurationSec)}
                {cuesCount > 0 ? ` • ${cuesCount.toLocaleString('th-TH')} ประโยค` : ''}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-white dark:bg-[#141416] overflow-hidden border border-[#E5E0D8] dark:border-white/10">
              <div
                className="h-full rounded-full bg-[#FF7A00] transition-all duration-500"
                style={{ width: `${Math.max(pct, completedChunks > 0 ? 3 : 0)}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8C857B] dark:text-[#9A9A9A]">
              <span>โมเดล: {subtitleMeta?.model || 'gemini-3.5-transcribe'}</span>
              {hasCheckpoint && (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <HardDrive className="w-3 h-3" />
                  บันทึก Checkpoint อัตโนมัติทุกช่วงแล้ว
                </span>
              )}
            </div>
          </div>
        )}

        {workerDetail && (
          <p className="text-xs text-[#6C655D] dark:text-[#9A9A9A] break-words">{workerDetail}</p>
        )}

        {cancelUrl && (
          <button
            type="button"
            onClick={cancelRun}
            disabled={cancelState !== 'idle'}
            className="w-full rounded-xl border border-red-500/30 px-4 py-2 text-xs sm:text-sm font-semibold text-red-600 hover:bg-red-500/10 disabled:opacity-60 dark:text-red-400 transition cursor-pointer"
          >
            {cancelState === 'idle' ? 'ยกเลิกการสร้างซับ' : 'กำลังยกเลิกผ่าน GitHub Actions…'}
          </button>
        )}
        {cancelError && (
          <p role="alert" className="text-xs text-red-500">
            {cancelError}
          </p>
        )}
      </div>
    );
  }

  // 2. Paused Quota / Failed / Cancelled Recovery Card
  const theme = isPausedQuota
    ? {
        wrapper: 'bg-amber-500/[0.07] dark:bg-amber-500/[0.09] border-amber-500/35',
        icon: <PauseCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />,
        titleColor: 'text-amber-900 dark:text-amber-200',
        badgeCls: 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/30',
        defaultTitle: 'พักงานซับชั่วคราว — โควตา API เต็ม',
        barColor: 'bg-amber-500',
      }
    : isFailed
      ? {
          wrapper: 'bg-rose-500/[0.06] dark:bg-rose-500/[0.08] border-rose-500/35',
          icon: <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />,
          titleColor: 'text-rose-900 dark:text-rose-200',
          badgeCls: 'bg-rose-500/20 text-rose-800 dark:text-rose-300 border-rose-500/30',
          defaultTitle: 'สร้างซับไตเติลไม่สำเร็จ',
          barColor: 'bg-rose-500',
        }
      : {
          wrapper: 'bg-[#F4F0E8] dark:bg-[#1E1E22] border-[#DFD9CE] dark:border-white/15',
          icon: <XCircle className="w-5 h-5 text-[#6C655D] dark:text-zinc-400 shrink-0 mt-0.5" />,
          titleColor: 'text-[#212529] dark:text-[#F1F1F1]',
          badgeCls: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300 border-zinc-500/25',
          defaultTitle: 'งานสร้างซับถูกยกเลิกหรือหมดเวลา',
          barColor: 'bg-[#FF7A00]',
        };

  const displayTitle = issue?.title || theme.defaultTitle;
  const displayDetail =
    issue?.detail ||
    workerDetail ||
    (isCancelled
      ? 'งานก่อนหน้าถูกยกเลิกหรือหมดเวลาบน GitHub Actions — สามารถกดสั่งทำงานใหม่จากปุ่มด้านล่างได้เลย'
      : 'เกิดข้อผิดพลาดระหว่างสร้างซับไตเติล กรุณาตรวจสอบ Log ด้านล่างแล้วสั่งลองใหม่');

  const resetTimeText = formatThaiDateTime(retryAvailableAt);

  return (
    <div role="alert" className={`p-4 sm:p-5 rounded-xl border space-y-3.5 ${theme.wrapper}`}>
      {/* Header + Code Badges */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2.5 min-w-0">
          {theme.icon}
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className={`text-sm font-bold ${theme.titleColor}`}>{displayTitle}</h4>
              {issue?.code && (
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono font-bold ${theme.badgeCls}`}>
                  {issue.code}
                </span>
              )}
              {issue?.httpStatus ? (
                <span className="px-1.5 py-0.5 rounded-md bg-black/5 dark:bg-white/10 text-[10px] font-mono font-semibold text-[#5C544B] dark:text-zinc-300">
                  HTTP {issue.httpStatus}
                </span>
              ) : null}
            </div>
            <p className="text-xs text-[#4A443D] dark:text-zinc-300 leading-relaxed break-words">
              {displayDetail}
            </p>
          </div>
        </div>
      </div>

      {/* Diagnostic Telemetry Grid */}
      {(subtitleMeta || issue) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {(issue?.model || subtitleMeta?.model) && (
            <div className="rounded-lg bg-white/75 dark:bg-[#141416]/80 border border-black/5 dark:border-white/10 px-3 py-2 flex items-center gap-2">
              <Cpu className="w-3.5 h-3.5 text-[#FF7A00] shrink-0" />
              <div className="min-w-0">
                <div className="text-[10px] text-[#8C857B] dark:text-zinc-400">โมเดลที่ทำงาน</div>
                <div className="font-mono font-semibold text-[#212529] dark:text-zinc-100 truncate">
                  {issue?.model || subtitleMeta?.model}
                </div>
              </div>
            </div>
          )}

          {issue?.failedChunkIndex && totalChunks > 0 && (
            <div className="rounded-lg bg-white/75 dark:bg-[#141416]/80 border border-black/5 dark:border-white/10 px-3 py-2 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="text-[10px] text-[#8C857B] dark:text-zinc-400">จุดที่หยุด</div>
                <div className="font-mono font-semibold text-[#212529] dark:text-zinc-100 truncate">
                  ช่วง {issue.failedChunkIndex}/{totalChunks}
                  {issue.failedRange ? ` (${issue.failedRange})` : ''}
                </div>
              </div>
            </div>
          )}

          {(retryAvailableAt || remainingSec != null) && (
            <div className="rounded-lg bg-white/75 dark:bg-[#141416]/80 border border-black/5 dark:border-white/10 px-3 py-2 flex items-center gap-2 sm:col-span-2">
              {quotaResetPassed ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              ) : (
                <Clock className="w-4 h-4 text-amber-500 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-[10px] text-[#8C857B] dark:text-zinc-400">เวลาโควตารีเซ็ตโดยประมาณ</div>
                {quotaResetPassed ? (
                  <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                    ครบเวลารอแล้ว — พร้อมกด &ldquo;ทำซับต่อ&rdquo; ได้เลย!
                  </div>
                ) : (
                  <div className="font-semibold text-[#212529] dark:text-zinc-100">
                    {resetTimeText ? `${resetTimeText} น. ` : ''}
                    {remainingSec > 0 ? (
                      <span className="font-mono text-amber-700 dark:text-amber-300">
                        (อีกประมาณ {formatThaiCountdown(remainingSec)})
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Saved Checkpoint Progress Bar */}
      {totalChunks > 0 && hasCheckpoint && (
        <div className="rounded-lg bg-white/80 dark:bg-[#141416]/85 border border-emerald-500/25 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
              <HardDrive className="w-3.5 h-3.5 shrink-0" />
              <span>
                บันทึก Checkpoint ไว้บน OneDrive แล้ว ({completedChunks}/{totalChunks} ช่วง • {pct}%)
              </span>
            </span>
            <span className="font-mono text-[#5C544B] dark:text-zinc-300 tabular-nums">
              {formatSubtitleClock(completedDurationSec)} / {formatSubtitleClock(totalDurationSec)}
              {cuesCount > 0 ? ` • ${cuesCount.toLocaleString('th-TH')} ประโยค` : ''}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[#EFECE6] dark:bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${theme.barColor}`}
              style={{ width: `${Math.max(pct, 3)}%` }}
            />
          </div>
          {remainingChunks > 0 && (
            <p className="text-[11px] text-[#6C655D] dark:text-zinc-400">
              เหลืออีก {remainingChunks} ช่วง ({nextChunkIndex}–{totalChunks}) — กดทำต่อจะเริ่มจากช่วงที่ {nextChunkIndex} ทันทีโดยไม่เสียโควตาซ้ำ
            </p>
          )}
        </div>
      )}

      {/* Recommended Next Action */}
      {issue?.recommendedAction && (
        <div className="text-xs text-[#4A443D] dark:text-zinc-300 bg-white/60 dark:bg-black/20 rounded-lg px-3 py-2 border border-black/5 dark:border-white/5">
          <span className="font-semibold text-[#212529] dark:text-white">คำแนะนำ: </span>
          {issue.recommendedAction}
        </div>
      )}

      {/* Raw Upstream Technical Error */}
      {issue?.rawError && (
        <details className="text-[11px] text-[#6C655D] dark:text-zinc-400">
          <summary className="cursor-pointer hover:text-[#212529] dark:hover:text-zinc-200 select-none font-medium">
            รายละเอียดเทคนิคจาก API
          </summary>
          <pre className="mt-1.5 p-2.5 rounded-lg bg-[#141416] text-zinc-300 font-mono text-[10px] whitespace-pre-wrap break-all border border-white/10">
            {issue.rawError}
          </pre>
        </details>
      )}

      {/* Direct Recovery Actions */}
      {(onResume || onRestartFresh) && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {onResume && (
            <button
              type="button"
              onClick={onResume}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FF7A00] hover:bg-[#E56D00] text-white text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{resumeButtonLabel}</span>
            </button>
          )}
          {onRestartFresh && hasCheckpoint && (
            <button
              type="button"
              onClick={handleRestartFresh}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#181818] hover:bg-[#F4F0E8] dark:hover:bg-[#242428] border border-[#E5E0D8] dark:border-white/15 text-[#5C544B] dark:text-zinc-300 text-xs font-semibold transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>เริ่มถอดเสียงใหม่ตั้งแต่ต้น</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
