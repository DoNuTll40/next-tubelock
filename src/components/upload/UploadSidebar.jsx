'use client';

import { formatSourceCodec, formatSourceAudio } from '@/lib/sourceTracks.mjs';
import { subtitleProgressLabel } from '@/lib/subtitleCheckpoint.mjs';
import { isRatingEvaluated } from '@/lib/ratingStatus';
import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  Gauge,
  Layers,
  RefreshCw,
  Timer,
} from 'lucide-react';
import { formatDetailedBytes, formatThaiDurationClock } from '@/lib/uploader';

export default function UploadSidebar({
  file,
  fileDetails,
  thumbnailUrl,
  currentStatus,
  transcodeProgress,
  stageDetail,
  uploadStats,
  isUploading,
  isRawUploaded,
  audioStatus,
  subtitleStatus,
  subtitleMeta = null,
  spriteSheetStatus,
  ratingCheckStatus,
  contentRating,
  thumbnailStatus = 'waiting',
  runnerSpecs,
  workerDetails = {},
}) {
  const [showTechDetails, setShowTechDetails] = useState(false);

  // Overall readiness bar
  const getOverallProgress = () => {
    if (currentStatus === 'READY') return 100;
    if (currentStatus === 'TRANSCODING') return Math.max(70, Math.min(99, 60 + Math.round((transcodeProgress || 0) * 0.4)));
    if (!isRawUploaded) return Math.max(5, Math.round((uploadStats?.percent || 0) * 0.4));
    let pct = 50;
    if (subtitleStatus === 'ready') pct += 25;
    if (isRatingEvaluated(ratingCheckStatus)) pct += 25;
    return pct;
  };

  // Task 1: Subtitle
  const getSubBadge = () => {
    const liveSub = workerDetails?.subtitles?.message || '';
    if (subtitleStatus === 'ready') return { label: 'เสร็จแล้ว', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400', desc: liveSub || 'สร้างซับ .SRT / .VTT สำเร็จ' };
    if (subtitleStatus === 'paused_quota') {
      return {
        label: subtitleProgressLabel(subtitleMeta, true),
        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
        desc: subtitleMeta?.issue?.title || liveSub || 'รอโควตาแล้วกดทำต่อใน Step 2',
      };
    }
    if (subtitleStatus === 'extracting' || subtitleStatus === 'processing' || audioStatus === 'extracting') {
      return {
        label: subtitleProgressLabel(subtitleMeta),
        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
        desc: liveSub || 'กำลังสกัดเสียงและสร้างซับ...',
      };
    }
    if (subtitleStatus === 'cancelled') return { label: 'ถูกยกเลิก', cls: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300', desc: liveSub || 'กดสั่งทำซับใหม่ได้ใน Step 2 หรือ Studio' };
    if (audioStatus === 'failed' || subtitleStatus === 'failed') return { label: 'ไม่สำเร็จ', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-400', desc: subtitleMeta?.issue?.title || liveSub || 'ลองสั่งใหม่อีกครั้งใน Step 2' };
    return { label: 'รอสั่งงาน', cls: 'bg-white dark:bg-[#181818] text-[#8C857B] dark:text-[#9A9A9A] border border-[#EFECE6] dark:border-white/10', desc: 'สั่งงานได้ที่ Step 2 หรือรันตอนเผยแพร่' };
  };

  // Task 2: Rating & HLS verification
  const getRatingBadge = () => {
    const liveRating = workerDetails?.rating?.message || '';
    if (ratingCheckStatus === 'AI_AUTO_SELECTED') return { label: 'AI จัดเรตแล้ว', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400', desc: 'AI ประเมินและตั้งเรตให้อัตโนมัติแล้ว' };
    if (ratingCheckStatus === 'VERIFIED_MATCH') return { label: 'ตรวจสอบแล้ว', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400', desc: 'AI ตรวจยืนยันเรตตรงตามที่เลือก' };
    if (ratingCheckStatus === 'VERIFIED_SAFE') return { label: 'ตรวจสอบแล้ว', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400', desc: 'ผลตรวจอยู่ในขอบเขตเรตที่เลือก' };
    if (ratingCheckStatus === 'MISMATCH_UPGRADED') return { label: 'ปรับเรตแล้ว', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400', desc: 'AI ปรับเรตขึ้นตามเนื้อหาที่พบ' };
    if (ratingCheckStatus === 'MISMATCH_WARNING') return { label: 'แจ้งเตือนเรต', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400', desc: 'ผลตรวจต่างจากที่เลือก — ตรวจดูใน Step 3' };
    if (ratingCheckStatus === 'failed' || spriteSheetStatus === 'failed') return { label: 'ไม่สำเร็จ', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-400', desc: liveRating || 'ลองกดให้ AI จัดเรตใหม่ใน Step 3' };
    if (spriteSheetStatus === 'generating' || ratingCheckStatus === 'analyzing') return { label: 'กำลังจัดเรต', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400', desc: liveRating || 'กำลังสร้างภาพและวิเคราะห์เรต...' };
    return {
      label: contentRating === 'auto' ? 'รอ AI จัดเรต' : 'ตรวจหลัง HLS',
      cls: 'bg-[#FF7A00]/10 text-[#FF7A00]',
      desc: contentRating === 'auto' ? 'กด "ให้ AI จัดเรต" ใน Step 3 หรือรอตอนเผยแพร่' : 'เลือกเอง — AI จะตรวจหลังหั่น HLS เสร็จ',
    };
  };

  // Task 3: HLS Stream
  const getHlsBadge = () => {
    const liveHls = workerDetails?.hls?.message || '';
    if (currentStatus === 'READY') return { label: 'พร้อมเล่น', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400', desc: liveHls || stageDetail || 'สตรีมหลายความละเอียดพร้อมใช้งาน' };
    if (currentStatus === 'FAILED') return { label: 'ล้มเหลว', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-400', desc: liveHls || stageDetail || 'เกิดข้อผิดพลาดในการส่งหรือแปลง HLS' };
    if (currentStatus === 'TRANSCODING') return { label: `${transcodeProgress}%`, cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400', desc: liveHls || stageDetail || `กำลังแปลงสตรีม HLS (${transcodeProgress}%)` };
    if (currentStatus === 'PROCESSING' || currentStatus === 'QUEUED') return { label: 'กำลังเตรียม', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400', desc: liveHls || stageDetail || 'กำลังเตรียมประมวลผลบนคลาวด์...' };
    return { label: 'รอเผยแพร่', cls: 'bg-white dark:bg-[#181818] text-[#8C857B] dark:text-[#9A9A9A] border border-[#EFECE6] dark:border-white/10', desc: 'เริ่มหั่นไฟล์เมื่อกดยืนยันใน Step 4' };
  };

  const overallPct = getOverallProgress();
  const subInfo = getSubBadge();
  const ratingInfo = getRatingBadge();
  const hlsInfo = getHlsBadge();

  const exactPct =
    typeof uploadStats?.percentExact === 'number'
      ? uploadStats.percentExact.toFixed(1)
      : Number(uploadStats?.percent || 0).toFixed(1);
  const uploadedBytes = Number(uploadStats?.uploadedBytes || 0);
  const totalBytes = Number(uploadStats?.totalBytes || fileDetails?.sizeBytes || 0);
  const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
  const speedMBs = uploadStats?.speedMBs || '0.0';
  const speedMbps = Number(uploadStats?.speedMbps ?? Math.round(Number(speedMBs) * 8));
  const avgSpeedMBs = uploadStats?.avgSpeedMBs || speedMBs;
  const elapsedSeconds = Number(uploadStats?.elapsedSeconds || 0);
  const etaSeconds = Number(uploadStats?.etaSeconds || 0);
  const parallelLanes = Number(uploadStats?.parallelLanes || 1);
  const lanes = Array.isArray(uploadStats?.lanes) ? uploadStats.lanes : [];
  const chunkSizeLabel = Number(uploadStats?.chunkSizeMB || 0);

  return (
    <div className="space-y-4 lg:sticky lg:top-28">
      <div className="bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        {/* Video Preview */}
        <div className="aspect-video rounded-xl overflow-hidden bg-[#151413] dark:bg-[#0d0d0d] relative flex items-center justify-center border border-[#EFECE6] dark:border-white/10">
          {thumbnailUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={thumbnailUrl}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover blur-md scale-110 opacity-50 pointer-events-none select-none"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={thumbnailUrl}
                alt="ตัวอย่างวิดีโอ"
                className="relative z-10 w-full h-full object-contain"
              />
            </>
          ) : (
            <div className="flex flex-col items-center justify-center text-[#8C857B] px-3 text-center">
              <Film className="w-10 h-10 stroke-[1.4] mb-1.5" />
              <span className="text-xs line-clamp-2">
                {thumbnailStatus === 'generating'
                  ? workerDetails?.thumbnail?.message || 'กำลังสร้างภาพตัวอย่าง 3 ช่วง...'
                  : thumbnailStatus === 'failed'
                  ? workerDetails?.thumbnail?.message || 'สร้างภาพตัวอย่างไม่สำเร็จ'
                  : 'รอสร้างภาพตัวอย่าง'}
              </span>
            </div>
          )}

          <div className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/70 text-[11px] font-mono text-white">
            {fileDetails.resolution || 'Auto'}
          </div>
          <div className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/75 text-[11px] font-mono text-white">
            {fileDetails.durationFormatted || '0:00'}
          </div>
        </div>

        {/* File Name */}
        <div>
          <div className="text-xs sm:text-sm font-semibold text-[#212529] dark:text-[#F1F1F1] truncate">
            {fileDetails.name || file?.name || 'วิดีโอต้นทาง'}
          </div>
          <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] mt-0.5 flex items-center justify-between font-mono">
            <span>{totalBytes > 0 ? formatDetailedBytes(totalBytes) : fileDetails.sizeFormatted}</span>
            <span>{formatSourceCodec(fileDetails.codec)}</span>
          </div>
        </div>

        {/* Overall Readiness Progress */}
        <div>
          <div className="flex items-center justify-between text-xs font-semibold mb-1.5">
            <span className="text-[#212529] dark:text-[#F1F1F1]">ความคืบหน้าบนคลาวด์</span>
            <span className="text-[#FF7A00] font-mono tabular-nums">{overallPct}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-[#F4F0E8] dark:bg-[#222222] overflow-hidden">
            <div
              className="h-full bg-[#FF7A00] transition-all duration-300 rounded-full"
              style={{ width: `${overallPct}%` }}
            />
          </div>
        </div>

        {/* Rich Live Upload Telemetry Panel (visible while actively uploading) */}
        {isUploading && (
          <div className="rounded-xl border border-[#FF7A00]/25 bg-[#FFF8F2] dark:bg-[#FF7A00]/[0.06] p-3.5 space-y-3">
            {/* Top row: status + exact percent */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex size-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FF7A00] opacity-75" />
                  <span className="relative inline-flex rounded-full size-2 bg-[#FF7A00]" />
                </span>
                <span className="text-xs font-bold text-[#212529] dark:text-[#F1F1F1] truncate">
                  อัปโหลดขึ้น OneDrive
                </span>
              </div>
              <span className="text-sm font-black font-mono tabular-nums text-[#FF7A00] shrink-0">
                {exactPct}%
              </span>
            </div>

            {/* Dedicated Upload Progress Bar */}
            <div className="space-y-1.5">
              <div className="w-full h-2 rounded-full bg-[#EFECE6] dark:bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#FF7A00] to-[#FFA24D] transition-all duration-200"
                  style={{ width: `${Math.min(100, Number(exactPct))}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                <span className="font-bold text-[#212529] dark:text-[#F1F1F1]">
                  {formatDetailedBytes(uploadedBytes)}{' '}
                  <span className="font-normal text-[#8C857B] dark:text-[#9A9A9A]">
                    / {formatDetailedBytes(totalBytes)}
                  </span>
                </span>
                <span className="text-[#8C857B] dark:text-[#AAAAAA]">
                  เหลือ {formatDetailedBytes(remainingBytes)}
                </span>
              </div>
            </div>

            {/* 2x2 Detailed Telemetry Grid */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] text-[#8C857B] dark:text-[#9A9A9A]">
                  <Gauge className="w-3 h-3 text-[#FF7A00] shrink-0" />
                  <span>ความเร็ว</span>
                </div>
                <div className="text-xs font-bold font-mono tabular-nums text-[#212529] dark:text-[#F1F1F1] mt-0.5">
                  {speedMBs} MB/s
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#8C857B] dark:text-[#888888]">
                  {speedMbps.toLocaleString('th-TH')} Mbps
                </div>
              </div>

              <div className="rounded-lg bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] text-[#8C857B] dark:text-[#9A9A9A]">
                  <Timer className="w-3 h-3 text-[#FF7A00] shrink-0" />
                  <span>เวลาที่เหลือ</span>
                </div>
                <div className="text-xs font-bold font-mono tabular-nums text-[#212529] dark:text-[#F1F1F1] mt-0.5">
                  {etaSeconds > 0 ? formatThaiDurationClock(etaSeconds) : 'กำลังคำนวณ...'}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#8C857B] dark:text-[#888888]">
                  เฉลี่ย {avgSpeedMBs} MB/s
                </div>
              </div>

              <div className="rounded-lg bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] text-[#8C857B] dark:text-[#9A9A9A]">
                  <Clock className="w-3 h-3 text-sky-500 shrink-0" />
                  <span>เวลาที่ใช้ไป</span>
                </div>
                <div className="text-xs font-bold font-mono tabular-nums text-[#212529] dark:text-[#F1F1F1] mt-0.5">
                  {formatThaiDurationClock(elapsedSeconds)}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#8C857B] dark:text-[#888888]">
                  {uploadStats.auto ? 'ส่งแล้ว ' + uploadStats.completedChunks + ' ก้อน' : 'ก้อน ' + (uploadStats.completedChunks ?? uploadStats.currentChunk) + '/' + uploadStats.totalChunks}
                </div>
              </div>

              <div className="rounded-lg bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] text-[#8C857B] dark:text-[#9A9A9A]">
                  <Layers className="w-3 h-3 text-emerald-500 shrink-0" />
                  <span>โหมดส่งไฟล์</span>
                </div>
                <div className="text-xs font-bold font-mono tabular-nums text-[#212529] dark:text-[#F1F1F1] mt-0.5">
                  {uploadStats.auto ? 'Auto · ' + uploadStats.activeLanes + ' เส้น' : parallelLanes > 1 ? `${parallelLanes} เส้นขนาน` : '1 เส้นเดี่ยว'}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#8C857B] dark:text-[#888888]">
                  {chunkSizeLabel ? `ก้อนละ ${chunkSizeLabel} MB` : 'Direct Graph'}
                </div>
              </div>
            </div>

            {/* Per-Lane Parallel Stream Visualizer */}
            {lanes.length > 1 && (
              <div className="pt-2 border-t border-[#FF7A00]/15 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-semibold text-[#8C857B] dark:text-[#AAAAAA]">
                  <span>{uploadStats.auto ? 'สถานะแต่ละส่วน' : 'สถานะแต่ละเส้นทางขนาน'}</span>
                  <span className="font-mono">
                    เสร็จแล้ว {lanes.filter((l) => l.status === 'done').length}/{lanes.length}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {lanes.map((lane) => {
                    const isDone = lane.status === 'done';
                    const isRetrying = lane.status === 'retrying';
                    return (
                      <div
                        key={lane.index}
                        className="rounded-lg bg-white/80 dark:bg-[#181818]/90 border border-[#EFECE6] dark:border-white/10 px-2 py-1.5 space-y-1"
                      >
                        <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                          <span className="font-semibold text-[#6C655D] dark:text-[#CCCCCC]">
                            {uploadStats.auto ? 'ส่วน' : 'เส้น'} {lane.index + 1}
                          </span>
                          {isDone ? (
                            <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-bold">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              100%
                            </span>
                          ) : lane.status === 'queued' ? (
                            <span>{lane.percent}% · รอคิว</span>
                          ) : isRetrying ? (
                            <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-semibold">
                              <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                              ลองใหม่
                            </span>
                          ) : (
                            <span className="text-[#8C857B] dark:text-[#AAAAAA]">
                              {lane.percent}% · {lane.speedMBs}
                            </span>
                          )}
                        </div>
                        <div className="w-full h-1 rounded-full bg-[#EFECE6] dark:bg-white/10 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-200 ${
                              isDone
                                ? 'bg-emerald-500'
                                : isRetrying
                                  ? 'bg-amber-500'
                                  : 'bg-[#FF7A00]'
                            }`}
                            style={{ width: `${lane.percent}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Clean Status List */}
        <div className="space-y-2">
          <div className="p-2.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#212529] dark:text-[#F1F1F1]">
                1. ไฟล์ต้นฉบับบนคลาวด์
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] leading-snug mt-0.5">
                {isRawUploaded
                  ? totalBytes > 0 && elapsedSeconds > 0
                    ? `อัปโหลดครบ ${formatDetailedBytes(totalBytes)} ใน ${formatThaiDurationClock(elapsedSeconds)} (เฉลี่ย ${avgSpeedMBs} MB/s)`
                    : 'พร้อมประมวลผลต่อ'
                  : isUploading
                    ? `${formatDetailedBytes(uploadedBytes)} / ${formatDetailedBytes(totalBytes)} • ${speedMBs} MB/s${etaSeconds > 0 ? ` • เหลือ ${formatThaiDurationClock(etaSeconds)}` : ''}`
                    : stageDetail || `กำลังเตรียมอัปโหลด (${exactPct}%)`}
              </div>
            </div>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full font-semibold font-mono tabular-nums shrink-0 ${
                isRawUploaded
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
              }`}
            >
              {isRawUploaded ? 'พร้อมแล้ว' : `${exactPct}%`}
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#212529] dark:text-[#F1F1F1]">
                2. ถอดเสียงและซับไตเติล
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] truncate">
                {subInfo.desc}
              </div>
            </div>
            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${subInfo.cls}`}>
              {subInfo.label}
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#212529] dark:text-[#F1F1F1]">
                3. เรตติ้งเนื้อหา
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] truncate">
                {ratingInfo.desc}
              </div>
            </div>
            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${ratingInfo.cls}`}>
              {ratingInfo.label}
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#212529] dark:text-[#F1F1F1]">
                4. แปลงสตรีม HLS
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#9A9A9A] truncate">
                {hlsInfo.desc}
              </div>
            </div>
            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${hlsInfo.cls}`}>
              {hlsInfo.label}
            </span>
          </div>
        </div>

        {/* Collapsible Technical Specs Drawer */}
        <button
          type="button"
          onClick={() => setShowTechDetails(!showTechDetails)}
          className="w-full py-2 px-3 rounded-xl border border-dashed border-[#DFD9CE] dark:border-white/15 text-[11px] text-[#8C857B] dark:text-[#9A9A9A] hover:text-[#212529] dark:hover:text-[#F1F1F1] transition flex items-center justify-between cursor-pointer"
        >
          <span>ข้อมูลไฟล์และรายละเอียดเทคนิค</span>
          {showTechDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {showTechDetails && (
          <div className="p-3 rounded-xl bg-[#F4F0E8] dark:bg-[#222222] border border-[#EFECE6] dark:border-white/10 text-[11px] space-y-1.5 font-mono text-[#6C655D] dark:text-[#AAAAAA]">
            <div className="flex flex-wrap justify-between gap-x-2">
              <span>ขนาดไฟล์</span>
              <span className="text-[#212529] dark:text-[#F1F1F1]">
                {totalBytes > 0 ? formatDetailedBytes(totalBytes) : fileDetails.sizeFormatted}
              </span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-2">
              <span>ความละเอียด / FPS</span>
              <span className="text-[#212529] dark:text-[#F1F1F1]">
                {fileDetails.resolution || 'รอตรวจ'} • {fileDetails.fps > 0
                  ? `${fileDetails.estimatedFps ? '≈ ' : ''}${fileDetails.fps} fps` : 'รอตรวจ FPS'}
              </span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-2">
              <span>สัดส่วน / บิตเรตรวมเฉลี่ย</span>
              <span className="text-[#212529] dark:text-[#F1F1F1]">
                {fileDetails.aspectRatio || 'รอตรวจ'} • {fileDetails.approxBitrate || 'รอตรวจ'}
              </span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-2">
              <span>ภาพ / เสียงต้นฉบับ</span>
              <span className="text-[#212529] dark:text-[#F1F1F1]">
                {formatSourceCodec(fileDetails.codec)} • {formatSourceAudio(fileDetails)}
              </span>
            </div>
            {runnerSpecs && (
              <div className="pt-1 border-t border-[#EFECE6] dark:border-white/10">
                Worker: {runnerSpecs.cpuModel} ({runnerSpecs.cpuCores} Cores)
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
