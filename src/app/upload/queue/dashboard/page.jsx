'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, Clock3, Cpu, Film, ListOrdered, RefreshCw, Search } from 'lucide-react';
import styles from './dashboard.module.css';

const phases = {
  planning: 'ตรวจไฟล์', waiting: 'รอคิว', merging: 'รวมไฟล์', working: 'กำลังทำงาน',
  finalizing: 'ตรวจและปิดงาน', extras: 'เสียงและ Dolby', done: 'เสร็จแล้ว',
  failed: 'พบข้อผิดพลาด', unknown: 'รอข้อมูล',
};

function etaText(seconds) {
  if (!seconds) return 'กำลังประเมิน';
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `≈ ${minutes} นาที` : `≈ ${Math.floor(minutes / 60)} ชม. ${minutes % 60} นาที`;
}

function Clip({ clip }) {
  return (
    <article className={styles.card}>
      <div className={styles.head}>
        <div className={styles.name}>
          <div className={styles.tags}>
            <strong>#{clip.id}</strong>
            {clip.versionId && <span>{clip.versionLabel || 'เวอร์ชัน ' + clip.versionId}</span>}
            <span data-phase={clip.phase}>{phases[clip.phase]}</span>
            {clip.legacy && <span>Workflow ต่อคลิป</span>}
            {clip.pending > 0 && <span>รออีก {clip.pending} งาน</span>}
            {clip.failed && <span data-phase="failed">บางงานล้มเหลว</span>}
          </div>
          <h2 title={clip.title}>{clip.title || 'วิดีโอไม่มีชื่อ'}</h2>
        </div>
        <div className={styles.metrics}>
          <div><small><Cpu size={14} /> เครื่องที่ใช้</small><b>{clip.workers ?? '—'}</b></div>
            <div><small><Clock3 size={14} /> เวลาที่เหลือ</small><b>{clip.phase === 'waiting' ? 'รอเริ่มงาน' : clip.failed ? '—' : etaText(clip.eta)}</b></div>
          <div><small>ความคืบหน้า</small><b className={styles.orange}>{clip.percent}%</b></div>
        </div>
      </div>
      <progress className={styles.overall} max="100" value={clip.percent} aria-label="ความคืบหน้ารวม" />
      {clip.lanes.length > 0 ? (
        <div className={styles.table}>
          {clip.lanes.map(lane => (
            <div className={styles.row} key={lane.label} data-phase={lane.phase}>
              <div>
                <b>{lane.label}</b>
                {lane.total > 1 && <small>
                  เสร็จ {lane.done}/{lane.total} ช่วง{lane.pending > 0 && ` · รออีก ${lane.pending} ช่วง`}
                </small>}
                {lane.failedShards?.length > 0 && (
                  <small className={styles.failedShards}>ล้มเหลวช่วง {lane.failedShards.join(', ')}</small>
                )}
              </div>
              <span className={styles.status}>{lane.mergeFailed ? 'รวมไฟล์ไม่สำเร็จ' : phases[lane.phase]}</span>
              <span className={styles.machines}>{lane.workers ? lane.workers + ' เครื่อง' : '—'}</span>
              <progress aria-label={lane.label} max="100" value={lane.percent} />
              <b className={styles.percent}>{lane.percent}%</b>
            </div>
          ))}
        </div>
      ) : <p className={styles.note}>กำลังรอข้อมูลความละเอียดจากตัวหั่น</p>}
    </article>
  );
}

export default function TranscodeDashboard() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function load() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const res = await fetch('/api/videos/queue/dashboard', {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (res.status === 401 || res.status === 403) {
          setSnapshot(null);
          setError('กรุณาเข้าสู่ระบบเพื่อดูคิวของคุณ');
          return;
        }
        if (!res.ok) throw Error('Queue unavailable');
        const next = await res.json();
        if (!controller.signal.aborted) {
          setSnapshot(next);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted) setError('อัปเดตไม่สำเร็จ กำลังลองใหม่');
      } finally { busy = false; }
    }
    const timer = setInterval(load, 5000);
    document.addEventListener('visibilitychange', load);
    load();
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [refresh]);

  const clips = snapshot?.clips || [];
  const used = clips.reduce((n, c) => n + (c.workers ?? 0), 0);
  const visible = clips.filter(c => ('#' + c.id + ' ' + c.title).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className={styles.page}>
      <Link href="/upload/queue" className={styles.back}><ArrowLeft size={16} /> คิวแปลงไฟล์</Link>
      <header className={styles.heading}>
        <h1>สถานะการหั่นวิดีโอ</h1>
        <div className={styles.live}>
          <span data-error={!!error} />
          {snapshot ? (error ? 'ข้อมูลล่าสุด ' : 'อัปเดต ') + new Date(snapshot.now).toLocaleTimeString('th-TH') : 'เชื่อมต่อคิว'}
          <button onClick={() => setRefresh(n => n + 1)} aria-label="อัปเดตข้อมูลตอนนี้"><RefreshCw size={16} /></button>
        </div>
      </header>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {snapshot ? <>
        <section className={styles.summary} aria-label="ภาพรวมคิว">
          <div>
            <small><Cpu size={17} /> {snapshot.admin ? 'เครื่องที่กำลังทำงาน' : 'เครื่องที่งานของคุณใช้'}</small>
            <strong>{used}<em> เครื่อง</em></strong>
            {snapshot.admin && <div className={styles.slots} aria-hidden="true">
              {Array.from({ length: 20 }, (_, i) => <i key={i} data-used={i < used} />)}
            </div>}
          </div>
          <div><small><Film size={17} /> กำลังทำงาน</small><strong>{clips.filter(c => c.workers > 0).length}<em> คลิป</em></strong></div>
          <div><small><ListOrdered size={17} /> รอเริ่มงาน</small><strong>{clips.filter(c => c.phase === 'waiting').length}<em> คลิป</em></strong></div>
        </section>
        <div className={styles.tools}>
          <span>{snapshot.admin ? 'ทุกคลิป' : 'คลิปของฉัน'} · {visible.length} รายการ</span>
          <label><Search size={16} /><input type="search" aria-label="ค้นหาชื่อหรือเลขคลิป" value={query}
            onChange={e => setQuery(e.target.value)} placeholder="ค้นหาชื่อหรือเลขคลิป" /></label>
        </div>
        {visible.map(c => <Clip key={c.id + '/' + c.versionId} clip={c} />)}
        {!visible.length && <div className={styles.empty}><CheckCircle2 size={26} />
          {query ? 'ไม่พบคลิปที่ค้นหา' : 'ไม่มีคลิปที่รอหรือกำลังหั่น'}</div>}
        <footer>อัปเดตทุก 5 วินาที · เวลาที่เหลือเป็นค่าประมาณตามความเร็วและจำนวนเครื่องปัจจุบัน</footer>
        {clips.some(c => c.legacy) && <footer>ตรวจจำนวนเครื่องจาก GitHub ทุก 30 วินาที · หั่นพร้อมกันสูงสุด 16 เครื่องต่อคลิป</footer>}
      </> : !error && <p role="status" className={styles.empty}>กำลังโหลดสถานะเครื่อง…</p>}
    </div>
  );
}
