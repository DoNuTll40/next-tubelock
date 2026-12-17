'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import {
  Gauge,
  Zap,
  Database,
  Cloud,
  Clock,
  CheckCircle2,
  RefreshCw,
  HardDrive,
  Terminal,
  ShieldCheck,
  Activity,
  Copy,
  Check,
} from 'lucide-react';
import slider from '@/components/Slider.module.css';
import VideoPicker, { VideoSummary } from './VideoPicker';
import { measureViewer, readVideo, stages } from './viewerTest';

const emptySteps = () => stages.map(name => ({ name, time: null, status: 'idle' }));

function CalculatorSlider({ label, unit, min, max, step = 1, value, onChange }) {
  const display = value.toLocaleString('th-TH') + ' ' + unit;
  return (
    <label className="block rounded-xl bg-black/[.035] px-3 pt-2.5 pb-1 dark:bg-white/5">
      <span className="flex flex-wrap justify-between gap-1 font-medium">
        <span>{label}</span>
        <span className="font-mono font-semibold text-brand">{display}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value}
        aria-label={label} aria-valuetext={display} className={slider.slider}
        style={{ '--level': ((value - min) / (max - min)) * 100 + '%' }}
        onChange={event => onChange(event.target.valueAsNumber)} />
    </label>
  );
}

export default function BenchmarkClient() {
  const [isRunningAll, setIsRunningAll] = useState(false);
  const [copied, setCopied] = useState(false);

  // Benchmark State Data
  const [dbBench, setDbBench] = useState(null);
  const [storageBench, setStorageBench] = useState(null);
  const [systemStats, setSystemStats] = useState(null);

  // Real TTFF Test State
  const [selectedVideoId, setSelectedVideoId] = useState('');
  const [videoList, setVideoList] = useState([]);
  const [ttffRunning, setTtffRunning] = useState(false);
  const [ttffResult, setTtffResult] = useState(null);
  const [waterfall, setWaterfall] = useState(emptySteps);
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState([]);
  const [listStatus, setListStatus] = useState('กำลังโหลดรายการ…');

  // Throughput Test State
  const [throughputRunning, setThroughputRunning] = useState(false);
  const [throughputResult, setThroughputResult] = useState(null);

  // Player Ref for TTFF test
  const testVideoRef = useRef(null);
  const controller = useRef(null);

  // Logs
  const [logs, setLogs] = useState([]);
  const addLog = useCallback((msg, type = 'info') => {
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [{ time, msg, type }, ...prev.slice(0, 49)]);
  }, []);

  const busy = isRunningAll || ttffRunning || throughputRunning;
  const video = videoList.find(v => String(v.id) === selectedVideoId);
  const samples = history.filter(r => r.videoId === selectedVideoId).map(r => r.totalMs).sort((a,b) => a-b);
  const median = Math.round((samples[Math.floor(samples.length/2)] + samples[Math.floor((samples.length-1)/2)]) / 2);
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/videos', { signal: abort.signal })
      .then(res => res.json())
      .then(data => {
        if (!data.success || !Array.isArray(data.data)) throw new Error();
        setVideoList(data.data);
        setSelectedVideoId(String(data.data[0]?.id ?? ''));
        setListStatus('ไม่มีวิดีโอในฟีด');
      })
      .catch(() => { if (!abort.signal.aborted) setListStatus('โหลดรายการไม่สำเร็จ กรุณารีเฟรชหน้า'); });
    return () => { abort.abort(); controller.current?.abort(); };
  }, []);


  // 1. Run DB & Backend Benchmark
  const runDbBenchmark = async () => {
    addLog('กำลังทดสอบ Neon PostgreSQL Serverless (Cold vs Warm & Payload Size)...');
    try {
      const res = await fetch('/api/benchmark?test=db');
      const data = await res.json();
      if (data?.tests?.db?.status === 'SUCCESS' && data.tests.db.slimQuery) {
        setDbBench(data.tests.db);
        addLog(
          `DB Benchmark สำเร็จ: Slim Query ${data.tests.db.slimQuery.timeMs}ms (${data.tests.db.slimQuery.payloadKb}KB) · Full payload ประมาณ ${data.tests.db.fullQuery?.payloadKb ?? '—'}KB`,
          'success'
        );
      } else {
        addLog(`DB Benchmark ล้มเหลว: ${data?.tests?.db?.error || 'ไม่สามารถเชื่อมต่อฐานข้อมูลได้ชั่วคราว'}`, 'error');
      }
    } catch (err) {
      addLog(`DB Benchmark ล้มเหลว: ${err.message}`, 'error');
    }
  };

  // 2. Run Storage & Graph API Ping
  const runStorageBenchmark = async () => {
    addLog('กำลังทดสอบ Microsoft Graph API & OneDrive Direct Endpoint...');
    try {
      const res = await fetch('/api/benchmark?test=storage');
      const data = await res.json();
      if (data?.tests?.storage?.status === 'SUCCESS') {
        setStorageBench(data.tests.storage);
        addLog(
          `Storage Ping สำเร็จ: Graph Auth Token ${data.tests.storage.graphTokenMs}ms | Drive Resolution ${data.tests.storage.driveResolutionMs}ms`,
          'success'
        );
      } else {
        addLog(`Storage Ping ล้มเหลว: ${data?.tests?.storage?.error || 'เชื่อมต่อ Storage ไม่สำเร็จ'}`, 'error');
      }
    } catch (err) {
      addLog(`Storage Ping ล้มเหลว: ${err.message}`, 'error');
    }
  };

  // 3. Run System Info
  const runSystemStats = async () => {
    try {
      const res = await fetch('/api/benchmark?test=system');
      const data = await res.json();
      if (data?.tests?.system?.status === 'SUCCESS') {
        setSystemStats(data.tests.system);
      }
    } catch (err) {}
  };

  async function runTtffTest() {
    const abort = new AbortController();
    controller.current = abort;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(45000)]);
    setTtffRunning(true);
    setTtffResult(null);
    setMessage('กำลังรอเฟรมแรก · เปิดแท็บนี้ไว้');
    const progress = times => setWaterfall(stages.map((name, i) => ({
      name, time: times[i], status: i < times.length ? 'done' : i === times.length ? 'running' : 'idle',
    })));
    progress([]);
    try {
      const result = await measureViewer(testVideoRef.current, selectedVideoId, signal, progress, first => {
        setTtffResult(first);
        setMessage('กำลังวัดการสะดุดและเฟรมตกต่ออีก 10 วินาที');
      });
      setTtffResult(result);
      setHistory(prev => [result, ...prev].slice(0, 20));
      setMessage('');
      addLog(`#${selectedVideoId} · ${result.engine} · ${result.height}p · TTFF ${result.totalMs} ms`, 'success');
    } catch (err) {
      const reason = signal.aborted ? (abort.signal.aborted ? 'หยุดทดสอบแล้ว' : 'หมดเวลาทดสอบ 45 วินาที') : err.message;
      setMessage(reason);
      setTtffResult(null);
      setWaterfall(prev => prev.map(s => s.status === 'running' ? { ...s, status: 'failed' } : s));
      addLog(reason, 'error');
    } finally {
      setTtffRunning(false);
    }
  }

  const runThroughputTest = async () => {
    setThroughputRunning(true);
    setThroughputResult(null);
    addLog('กำลังเริ่มการทดสอบ Storage Throughput (ดาวน์โหลดจริง 3 รอบ)...');
    try {
      const signal = AbortSignal.timeout(45000);
      const sourceData = await readVideo(selectedVideoId, '/source', signal);
      const chunks = sourceData.items?.filter(i => /[.](ts|m4s)$/i.test(i.name) && i.downloadUrl) || [];
      if (!chunks.length) throw new Error('ไม่พบชิ้นวิดีโอ HLS');
      const runs = [];

      for (let i = 1; i <= 3; i++) {
        const t0 = performance.now();
        const sample = chunks[Math.floor(chunks.length * i / 4)];
        const res = await fetch(sample.downloadUrl, { cache: 'no-store', signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        const t1 = performance.now();
        const durationSec = (t1 - t0) / 1000;
        if (!blob.size || /text|json/.test(blob.type)) throw new Error('ข้อมูลวิดีโอไม่ถูกต้อง');
        const megabits = blob.size * 8 / 1000000;
        const speedMbps = megabits / (durationSec || 0.001);

        runs.push({
          run: i,
          sizeKb: Math.round(blob.size / 1024),
          timeMs: Math.round(t1 - t0),
          speedMbps: Math.round(speedMbps * 10) / 10,
        });
      }

      const avgSpeed = Math.round((runs.reduce((acc, r) => acc + r.speedMbps, 0) / runs.length) * 10) / 10;
      const avgLatency = Math.round(runs.reduce((acc, r) => acc + r.timeMs, 0) / runs.length);

      setThroughputResult({
        runs,
        avgSpeed,
        avgLatency,
        videoId: selectedVideoId,
      });

      addLog(`Throughput Test เสร็จสิ้น: ความเร็วเฉลี่ย ${avgSpeed} Mbps (Latency: ${avgLatency} ms)`, 'success');
    } catch (err) {
      addLog(`Throughput Test ล้มเหลว: ${err.message}`, 'error');
    } finally {
      setThroughputRunning(false);
    }
  };

  // Run Full Benchmark Suite
  const runFullSuite = async () => {
    setIsRunningAll(true);
    setLogs([]);
    addLog('🚀 เริ่มรันการทดสอบ Full Benchmark Suite ของ TubeLock...');
    try {
      await runSystemStats();
      await runDbBenchmark();
      await runStorageBenchmark();
      await runTtffTest();
      await runThroughputTest();
      addLog('สิ้นสุดการทดสอบ · ตรวจผลแต่ละรายการในบันทึก', 'info');
    } finally {
      setIsRunningAll(false);
    }
  };

  // Copy report
  const copyReport = async () => {
    const report = {
      system: systemStats,
      database: dbBench,
      storage: storageBench,
      stages,
      history,
      ttff: ttffResult,
      throughput: throughputResult,
      generatedAt: new Date().toISOString(),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    } catch {
      addLog('คัดลอกรายงานไม่ได้ โปรดตรวจสิทธิ์คลิปบอร์ด', 'error');
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Free Tier Calculator State
  const [calcDurationMin, setCalcDurationMin] = useState(15);
  const [calcChunkSec, setCalcChunkSec] = useState(4);
  const [calcDailyViewers, setCalcDailyViewers] = useState(250);

  const chunksPerVideo = Math.ceil((calcDurationMin * 60) / calcChunkSec);
  const totalDailyRequests = calcDailyViewers * (chunksPerVideo + 15);
  const workerPercent = Math.min(100, Math.round((totalDailyRequests / 100000) * 100));

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0F0F0F] text-[#212529] dark:text-[#F1F1F1] p-4 sm:p-8 selection:bg-[#FF7A00]/25 selection:text-black dark:selection:text-white transition-colors duration-200">
      <div className="max-w-7xl mx-auto space-y-6 sm:space-y-8">
        {/* ========================================================================= */}
        {/* HEADER SECTION: Adaptive TubeLock Light / Dark Design                     */}
        {/* ========================================================================= */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[#EFECE6] dark:border-white/10">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-[#FF7A00]/10 dark:bg-[#FF7A00]/15 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00] shadow-sm">
                <Gauge className="w-5 h-5 stroke-[2.2]" />
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#212529] dark:text-[#F1F1F1] flex items-center gap-2">
                TubeLock Benchmark Lab
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-mono font-semibold">
                  Viewer
                </span>
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-[#8C857B] dark:text-[#AAAAAA] mt-1.5 max-w-2xl font-normal">
              ห้องทดลองวัดประสิทธิภาพสถาปัตยกรรม Private Cloud Streaming: Time to First Frame, Neon Serverless Latency, Throughput และ Free-Tier Health
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={copyReport}
              className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#181818] hover:bg-[#F5F2EB] dark:hover:bg-white/10 border border-[#EFECE6] dark:border-white/10 text-xs font-semibold text-[#212529] dark:text-[#E1E1E1] shadow-2xs transition-all flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'คัดลอกรายงานแล้ว' : 'Export Report'}</span>
            </button>

            <button
              type="button"
              disabled={busy || !video}
              onClick={runFullSuite}
              className="px-5 py-2.5 rounded-xl brand-action font-semibold text-xs sm:text-sm shadow-md shadow-[#FF7A00]/25 flex items-center gap-2 transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {isRunningAll ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>กำลังทดสอบทุกมิติ...</span>
                </>
              ) : (
                <>
                  <Zap className="w-4 h-4 fill-current" />
                  <span>Run Full Benchmark Suite</span>
                </>
              )}
            </button>
          </div>
        </div>
        <section className="rounded-2xl border border-current/10 bg-white p-5 dark:bg-[#181818]">
          <div className="grid min-w-0 items-center gap-5 lg:grid-cols-2">
            <div className="min-w-0">
              <h2 className="font-semibold">วิดีโอทดสอบ · {videoList.length} รายการในฟีด</h2>
              <VideoPicker videos={videoList} selected={video} disabled={busy} onSelect={id => {
                setSelectedVideoId(String(id));
                setWaterfall(emptySteps());
                setTtffResult(null);
                setThroughputResult(null);
                setMessage('');
              }} />
            </div>
            <div className="min-w-0 border-current/10 max-lg:border-t max-lg:pt-4 lg:border-l lg:pl-5">
              {video ? <VideoSummary video={video} /> : <p className="text-sm opacity-70">{listStatus}</p>}
            </div>
          </div>
          {history.length > 0 && <details className="mt-4 text-sm">
            <summary className="cursor-pointer">ประวัติในหน้านี้ · {history.length} รอบล่าสุด</summary>
            {history.map(r => <p key={r.timestamp} className="mt-2 font-mono text-xs">
              {new Date(r.timestamp).toLocaleTimeString()} · #{r.videoId} · {r.height}p · {r.totalMs} ms · สะดุด {r.stalls} ครั้ง · เฟรมตก {r.dropped ?? '—'}
            </p>)}
          </details>}
        </section>
        {/* ========================================================================= */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {/* Card 1: TTFF */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs flex flex-col justify-between relative overflow-hidden transition-colors">
            <div className="flex items-center justify-between text-[#8C857B] dark:text-[#AAAAAA] text-xs font-medium">
              <span>Time to First Frame</span>
              <Clock className="w-4 h-4 text-[#FF7A00]" />
            </div>
            <div className="mt-3">
              <div className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-[#212529] dark:text-white">
                {ttffResult ? `${ttffResult.totalMs} ms` : '—'}
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#888888] mt-1 flex items-center gap-1 font-medium">
                {ttffResult ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Rendered in {(ttffResult.totalMs / 1000).toFixed(2)}s</span>
                ) : (
                  'กด Run TTFF Test เพื่อวัดค่าจริง'
                )}
              </div>
            </div>
          </div>

          {/* Card 2: DB Latency */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs flex flex-col justify-between relative overflow-hidden transition-colors">
            <div className="flex items-center justify-between text-[#8C857B] dark:text-[#AAAAAA] text-xs font-medium">
              <span>Neon DB Warm Ping</span>
              <Database className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            </div>
            <div className="mt-3">
              <div className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-[#212529] dark:text-white">
                {dbBench?.pingMs != null ? `${dbBench.pingMs} ms` : '—'}
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#888888] mt-1 flex items-center gap-1 font-medium">
                {dbBench?.slimQuery ? (
                  <span className="text-cyan-600 dark:text-cyan-400 font-semibold">Slim Query: {dbBench.slimQuery.timeMs} ms</span>
                ) : (
                  'กด Run DB Bench'
                )}
              </div>
            </div>
          </div>

          {/* Card 3: Storage Speed */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs flex flex-col justify-between relative overflow-hidden transition-colors">
            <div className="flex items-center justify-between text-[#8C857B] dark:text-[#AAAAAA] text-xs font-medium">
              <span>HLS · ความเร็วรับข้อมูล</span>
              <Cloud className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            </div>
            <div className="mt-3">
              <div className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-[#212529] dark:text-white">
                {throughputResult ? `${throughputResult.avgSpeed} Mbps` : '—'}
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#888888] mt-1 flex items-center gap-1 font-medium">
                {throughputResult ? (
                  <span className="text-blue-600 dark:text-blue-400 font-semibold">เวลาโหลดเฉลี่ย {throughputResult.avgLatency} ms</span>
                ) : (
                  'กด Run Throughput Test'
                )}
              </div>
            </div>
          </div>

          {/* Card 4: Payload Optimization */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs flex flex-col justify-between relative overflow-hidden transition-colors">
            <div className="flex items-center justify-between text-[#8C857B] dark:text-[#AAAAAA] text-xs font-medium">
              <span>Payload Reduction</span>
              <ShieldCheck className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            </div>
            <div className="mt-3">
              <div className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-purple-600 dark:text-purple-400">
                {dbBench?.savings ? `${dbBench.savings.byteReductionPct}%` : '—'}
              </div>
              <div className="text-[11px] text-[#8C857B] dark:text-[#888888] mt-1 flex items-center gap-1 font-medium">
                <span className="text-purple-600 dark:text-purple-300 font-semibold truncate">
                  {dbBench?.slimQuery && dbBench?.fullQuery
                    ? `${dbBench.slimQuery.payloadKb} KB vs ~${dbBench.fullQuery.payloadKb} KB`
                    : 'รัน DB Benchmark เพื่อวัดขนาด'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* WATERFALL LATENCY VISUALIZER                                              */}
        {/* ========================================================================= */}
        <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs space-y-4 transition-colors">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-[#212529] dark:text-[#F1F1F1] flex items-center gap-2">
                <Activity className="w-4.5 h-4.5 text-[#FF7A00]" />
                เวลาจนเห็นเฟรมแรก (TTFF)
              </h2>
              <p className="text-xs text-[#8C857B] dark:text-[#AAAAAA] mt-0.5">
                วัดจากเบราว์เซอร์นี้ตั้งแต่ขอข้อมูลจนเห็นภาพ แล้วตรวจการสะดุดอีก 10 วินาทีหรือจนคลิปจบ
              </p>
            </div>

            <button type="button" disabled={isRunningAll || throughputRunning || !video}
              onClick={() => ttffRunning ? controller.current.abort() : runTtffTest()}
              className="rounded-xl brand-action px-4 py-2 text-sm font-bold disabled:opacity-50">
              {ttffRunning ? 'หยุดทดสอบ' : 'ทดสอบ TTFF'}
            </button>
          </div>

          {/* Waterfall Steps */}
          <div className="space-y-3 pt-2">
            {waterfall.map((step) => {
              const maxTime = Math.max(...waterfall.map((s) => s.time || 0), 100);
              const widthPct = step.time ? Math.max(8, Math.min(100, (step.time / maxTime) * 100)) : 0;

              return (
                <div key={step.name} className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                  <div className="w-48 sm:w-56 font-mono font-medium text-[#212529] dark:text-zinc-300 truncate">
                    {step.name}
                  </div>

                  <div className="flex-1 sm:mx-4 h-7 bg-[#F5F2EB] dark:bg-[#0B0C0D] rounded-xl p-1 relative flex items-center overflow-hidden border border-[#EFECE6] dark:border-white/5">
                    {step.status === 'running' && (
                      <div className="h-full w-full bg-[#FF7A00]/25 animate-pulse rounded-lg" />
                    )}
                    {step.status === 'done' && (
                      <div
                        className="h-full bg-gradient-to-r from-[#FF7A00] to-[#FFA14A] rounded-lg transition-all duration-500 flex items-center justify-end pr-2.5 text-[11px] font-mono text-white font-bold shadow-xs"
                        style={{ width: `${widthPct}%` }}
                      >
                        {step.time} ms
                      </div>
                    )}
                    {step.status === 'failed' && <span className="text-red-500">ไม่สำเร็จ</span>}
                    {step.status === 'idle' && (
                      <span className="text-[11px] text-[#8C857B] dark:text-zinc-600 pl-2">รอดำเนินการ...</span>
                    )}
                  </div>

                  <div className="w-20 text-right font-mono font-bold text-[#212529] dark:text-zinc-200">
                    {step.time != null ? `${step.time} ms` : '—'}
                  </div>
                </div>
              );
            })}
          </div>

          {message && <p role="status" className="text-brand text-sm">{message}</p>}
          {ttffResult?.sampleMs != null && (
            <div className="grid gap-3 sm:grid-cols-3 text-sm">
              <span>สะดุด {ttffResult.stalls} ครั้ง · {ttffResult.stallMs} ms</span>
              <span>เฟรมตก {ttffResult.dropped ?? '—'} · วัด {(ttffResult.sampleMs/1000).toFixed(1)} วินาที</span>
              <span>มัธยฐาน TTFF {median} ms · {samples.length} รอบ</span>
            </div>
          )}
          <div className="mt-4 pt-4 border-t border-[#F5F2EB] dark:border-white/10 flex items-center justify-between text-xs text-[#8C857B] dark:text-[#AAAAAA]">
            <div className="flex items-center gap-2">
              <div className="w-2.5 h-2.5 rounded-full bg-current" />
              <span>{ttffResult ? `${ttffResult.engine} · ${ttffResult.height}p · ${ttffResult.method === 'frame' ? 'เฟรมแรก' : 'ประมาณจาก playing'}` : 'รอผลการเล่น'}</span>
            </div>
            <video ref={testVideoRef} className="w-18 h-10 rounded-lg bg-black object-cover border border-[#EFECE6] dark:border-white/10 shadow-xs" muted playsInline />
          </div>
        </div>

        {/* ========================================================================= */}
        {/* SECTION 3: DEEP TEST LAB (DB vs STORAGE vs FREE-TIER CALCULATOR)           */}
        {/* ========================================================================= */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Col 1: Neon DB Stress & Projection */}
          <div className="p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs space-y-4 transition-colors">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#212529] dark:text-white flex items-center gap-2">
                <Database className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                Neon DB: Slim vs Full
              </h3>
              <button
                type="button"
                disabled={busy} onClick={runDbBenchmark}
                className="text-xs text-cyan-600 dark:text-cyan-400 hover:opacity-80 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                ทดสอบสด
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3.5 rounded-xl bg-[#FBF9F5] dark:bg-[#111213] border border-[#EFECE6] dark:border-white/5 space-y-1">
                <div className="flex justify-between text-[#212529] dark:text-zinc-300 font-medium">
                  <span>⚡ Slim Projection (Optimized)</span>
                  <span className="font-mono text-cyan-600 dark:text-cyan-400 font-bold">
                    {dbBench?.slimQuery ? `${dbBench.slimQuery.timeMs} ms` : '—'}
                  </span>
                </div>
                <div className="flex justify-between text-[11px] text-[#8C857B] dark:text-zinc-500">
                  <span>Payload Size:</span>
                  <span className="font-mono text-[#212529] dark:text-zinc-300">
                    {dbBench?.slimQuery ? `${dbBench.slimQuery.payloadKb} KB` : '—'}
                  </span>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-[#FBF9F5] dark:bg-[#111213] border border-[#EFECE6] dark:border-white/5 space-y-1">
                <div className="flex justify-between text-[#212529] dark:text-zinc-300 font-medium">
                  <span>Full Payload (ประมาณจาก PostgreSQL)</span>
                  <span className="font-mono text-rose-600 dark:text-rose-400 font-bold">
                    —
                  </span>
                </div>
                <div className="flex justify-between text-[11px] text-[#8C857B] dark:text-zinc-500">
                  <span>Payload Size:</span>
                  <span className="font-mono text-[#212529] dark:text-zinc-300">
                    {dbBench?.fullQuery ? `${dbBench.fullQuery.payloadKb} KB` : '—'}
                  </span>
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{dbBench?.savings ? `Slim payload เล็กลงประมาณ ${dbBench.savings.byteReductionPct}%` : 'รัน DB Benchmark เพื่อดูส่วนต่างขนาดข้อมูล'}</span>
              </div>
            </div>
          </div>

          {/* Col 2: Storage & Throughput */}
          <div className="p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs space-y-4 transition-colors">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#212529] dark:text-white flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                ดาวน์โหลด HLS · 3 ตัวอย่าง
              </h3>
              <button
                type="button"
                disabled={busy || !video}
                onClick={runThroughputTest}
                className="text-xs text-blue-600 dark:text-blue-400 hover:opacity-80 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                {throughputRunning ? <RefreshCw className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                ทดสอบสปีด
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              {throughputResult?.runs ? (
                throughputResult.runs.map((r) => (
                  <div key={r.run} className="p-3 rounded-xl bg-[#FBF9F5] dark:bg-[#111213] border border-[#EFECE6] dark:border-white/5 flex justify-between items-center">
                    <span className="text-[#8C857B] dark:text-zinc-400 font-mono">รอบที่ {r.run} ({r.sizeKb} KB)</span>
                    <div className="text-right">
                      <span className="font-mono font-bold text-blue-600 dark:text-blue-400">{r.speedMbps} Mbps</span>
                      <span className="text-[10px] text-[#8C857B] dark:text-zinc-500 ml-2">({r.timeMs} ms)</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-6 text-center text-[#8C857B] dark:text-zinc-500 text-xs">
                  คลิก &ldquo;ทดสอบสปีด&rdquo; เพื่อดาวน์โหลด Chunk จริง 3 ครั้งและคำนวณ Bandwidth
                </div>
              )}

              {throughputResult && (
                <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-blue-300 text-[11px] flex items-center justify-between font-medium">
                  <span>ความเร็วเฉลี่ย:</span>
                  <span className="font-mono font-bold text-sm">{throughputResult.avgSpeed} Mbps</span>
                </div>
              )}
            </div>
          </div>

          {/* Col 3: $0 Free Tier Limit Simulator */}
          <div className="p-5 rounded-2xl bg-white dark:bg-[#181818] border border-[#EFECE6] dark:border-white/10 shadow-xs space-y-4 transition-colors">
            <h3 className="text-sm font-bold text-[#212529] dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#FF7A00]" />
              $0 Free Tier Headroom Calculator
            </h3>

            <div className="space-y-3 text-xs">
              <CalculatorSlider label="ความยาวคลิปเฉลี่ย" unit="นาที" min={3} max={60}
                value={calcDurationMin} onChange={setCalcDurationMin} />
              <CalculatorSlider label="จำนวนคนดูต่อวัน (ดูจบ)" unit="คน/วัน" min={50} max={1500} step={50}
                value={calcDailyViewers} onChange={setCalcDailyViewers} />

              {/* Result meter */}
              <div className="p-3.5 rounded-xl bg-[#FBF9F5] dark:bg-[#111213] border border-[#EFECE6] dark:border-white/5 space-y-2">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#8C857B] dark:text-zinc-400">Workers Invocations:</span>
                  <span className="font-mono text-[#212529] dark:text-zinc-200 font-bold">
                    {totalDailyRequests.toLocaleString()} / 100k
                  </span>
                </div>

                <div className="w-full h-2.5 bg-[#EFECE6] dark:bg-zinc-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      workerPercent > 80 ? 'bg-rose-500' : workerPercent > 50 ? 'bg-amber-500' : 'bg-[#FF7A00]'
                    }`}
                    style={{ width: `${workerPercent}%` }}
                  />
                </div>

                <div className="text-[10px] text-[#8C857B] dark:text-zinc-400 text-right font-medium">
                  ใช้โควตา Worker ไป {workerPercent}%
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* LIVE TERMINAL LOGS: Sleek Adaptive Dev Console                            */}
        {/* ========================================================================= */}
        <div className="p-5 rounded-2xl bg-white dark:bg-[#141414] border border-[#EFECE6] dark:border-white/10 shadow-xs space-y-3 font-mono transition-colors">
          <div className="flex items-center justify-between text-xs text-[#8C857B] dark:text-zinc-400 border-b border-[#F5F2EB] dark:border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#FF7A00]" />
              <span className="font-bold text-[#212529] dark:text-zinc-200">Benchmark Execution Logs</span>
            </div>
            <span className="text-[11px] text-[#8C857B] dark:text-zinc-500">Live Telemetry</span>
          </div>

          <div className="max-h-48 overflow-y-auto space-y-1.5 text-xs pr-1">
            {logs.length === 0 ? (
              <div className="text-[#8C857B] dark:text-zinc-600 italic py-2">กดปุ่ม Run Full Benchmark Suite เพื่อเริ่มบันทึก telemetry...</div>
            ) : (
              logs.map((l, i) => (
                <div key={i} className="flex gap-2">
                  <span className="text-[#8C857B] dark:text-zinc-500 shrink-0">[{l.time}]</span>
                  <span
                    className={
                      l.type === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : l.type === 'error'
                        ? 'text-rose-600 dark:text-rose-400 font-medium'
                        : 'text-[#212529] dark:text-zinc-300'
                    }
                  >
                    {l.msg}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
