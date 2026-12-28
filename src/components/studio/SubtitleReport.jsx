'use client';

import { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import { formatMsToSrtTimestamp as stamp } from '@/lib/subtitleUtils';

const labels = {
  activity:'เสียงที่ยังไม่มีซับ', speed:'เวลาอ่านสั้น', fragment:'ฟังทวนคำ', split:'คำแปลขาดช่วง',
  timing:'ตรวจเวลา', lost:'คิวเดิมขาดหาย', language:'ภาษาอื่นปน', meaning:'ความหมาย', deferred:'ถอดเสียงไม่ครบ',
};
const reasons = {
  consistency:'แปลคำเดียวกันต่างกัน', unclear:'ฟังไม่ชัด', action:'อาจเพิ่มการกระทำ',
  particle:'คำช่วย', 'split-word':'คำอาจถูกตัด', fragment:'เศษคำ', boundary:'รอยต่อประโยค',
  listen:'ฟังต้นฉบับ', negative:'คำปฏิเสธ', question:'คำถาม', number:'ตัวเลข', term:'ศัพท์เฉพาะ',
  fluency:'สำนวนภาษาพูด', speaker:'ผู้พูด',
};
const sounds = {speech:'คล้ายคำพูด',breath:'เสียงหายใจ',interjection:'เสียงอุทาน',sound:'เสียงประกอบ',unknown:'ยังแยกเสียงไม่ได้'};
const size = 8;

export default function SubtitleReport({quality:q}) {
  const [filter,setFilter] = useState('');
  const [page,setPage] = useState(0);
  const rows = [...(q.issues || []), ...(q.meaning?.issues || []).map(r=>({...r,kind:'meaning'})),
    ...(q.deferred || []).map(r=>({...r,kind:'deferred'}))].sort((a,b)=>a.startMs-b.startMs);
  const total = (q.count || 0)+(q.meaning?.count || 0)+(q.deferred?.length || 0);
  if (!total) return null;
  const counts = {};
  for (const r of rows) counts[r.kind]=(counts[r.kind]||0)+1;
  const selected = filter ? rows.filter(r=>r.kind===filter) : rows;
  const pages = Math.max(1,Math.ceil(selected.length/size));
  const current = Math.min(page,pages-1);
  const button = 'rounded-lg border border-current/15 p-1.5 enabled:hover:text-orange-500 disabled:opacity-30';
  return (
    <details className="group rounded-xl border border-black/10 bg-black/[.02] text-xs text-zinc-700 dark:border-white/10 dark:bg-white/[.025] dark:text-zinc-300">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <ListChecks size={17} className="text-orange-500" />
        <span className="font-semibold">รายงานตรวจซับ</span>
        <span className="text-zinc-500 dark:text-zinc-400">{q.count || 0} จุด · ทวนความหมาย {q.meaning?.count || 0} คิว{q.deferred?.length ? ' · ถอดไม่ครบ '+q.deferred.length : ''}</span>
        <ChevronDown size={16} className="ml-auto transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-current/10 px-4 pb-3 pt-2">
        <p className="leading-5">ช่วงที่มีเสียงอาจไม่มีบทพูด {q.offline && '· ตรวจออฟไลน์ '+q.offline.checked+' จุด · เพิ่ม '+q.offline.added+' คิว · ปรับเวลา '+q.offline.retimed+' คิว'}</p>
        {rows.length<total && <p className="text-amber-600 dark:text-amber-400">รายงานเดิมมีรายละเอียด {rows.length} จาก {total} รายการ ตัวกรองนับเฉพาะที่บันทึกไว้</p>}
        <div className="my-2 flex flex-wrap gap-1.5">
          {['',...Object.keys(counts)].map(k=>(
            <button type="button" key={k} aria-pressed={filter===k} onClick={()=>{setFilter(k);setPage(0);}}
              className="rounded-full border border-current/15 px-3 py-1.5 aria-pressed:border-orange-500/40 aria-pressed:bg-orange-500/10 aria-pressed:text-orange-600 dark:aria-pressed:text-orange-400">
              {k ? labels[k] || 'อื่น ๆ' : 'ทั้งหมด'} {k ? counts[k] : rows.length}
            </button>
          ))}
        </div>
        <ol className="divide-y divide-current/10">
          {selected.slice(current*size,(current+1)*size).map((r,i)=>(
            <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
              <span className="font-mono text-[11px] tabular-nums">{stamp(r.startMs)} – {stamp(r.endMs)}</span>
              <span>{r.cue && '#'+r.cue+' · '}{labels[r.kind] || 'ตรวจเพิ่มเติม'}</span>
              <span className="text-zinc-500 dark:text-zinc-400">{r.kind==='meaning'
                ? [...r.original,...r.meaning].map(v=>reasons[v] || 'ทวนคำแปล').join(' · ')
                : sounds[r.sound]}</span>
            </li>
          ))}
        </ol>
        {pages>1 && <div className="flex items-center justify-end gap-3 border-t border-current/10 pt-2">
          <span aria-live="polite">หน้า {current+1} / {pages}</span>
          <button type="button" aria-label="หน้าก่อนหน้า" className={button} disabled={!current} onClick={()=>setPage(current-1)}><ChevronLeft size={15}/></button>
          <button type="button" aria-label="หน้าถัดไป" className={button} disabled={current+1>=pages} onClick={()=>setPage(current+1)}><ChevronRight size={15}/></button>
        </div>}
      </div>
    </details>
  );
}
