import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { checkpointError, signature } from './subtitle-progress.mjs';

// Overlap adjacent windows so a hard cut cannot hide both ends of a word.
export function localWindows(issues, duration, focus = []) {
  const windows = [];
  for (const {startMs:a,endMs:b} of [...focus,...issues.filter(i=>i.kind==='activity')]) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a<0 || b<=a || b>duration)
      throw checkpointError('ช่วงฟังทวนไม่ถูกต้อง');
    for (let x=a; x<b; x+=6000) {
      const start = Math.max(0,x-1200), end = Math.min(duration,Math.min(b,x+6000)+1200);
      if (!windows.some(([l,r])=>l<=start && r>=end)) windows.push([start,end]);
    }
  }
  return windows;
}

export async function localReview({file, audioId, language, windows, model, cache, save}) {
  if (!model || !windows.length) return [];
  const key = w=>signature(['whisper-v1',audioId,language,model,...w]);
  const pending = windows.filter(w=>!cache[key(w)]);
  if (pending.length) {
    const script = fileURLToPath(new URL('./local-subtitle-review.py',import.meta.url));
    const child = spawn('python',[script,file,language,model],{stdio:['pipe','pipe','inherit']});
    const done = new Promise(resolve=>{
      child.once('error',()=>resolve(false));
      child.once('close',code=>resolve(code===0));
    });
    child.stdin.on('error',()=>{}); // A missing model exits before reading stdin.
    child.stdin.end(JSON.stringify(pending));
    let i=0;
    try {
      for await (const line of createInterface({input:child.stdout})) {
        const row=JSON.parse(line), w=pending[i++];
        if (!w || row.start!==w[0] || row.end!==w[1] || !Array.isArray(row.cues))
          throw checkpointError('ผลตรวจเสียงในเครื่องไม่ตรงกับช่วงที่ขอ');
        cache[key(w)]={...row,model};
        await save();
      }
      if (!(await done) || i!==pending.length) throw checkpointError('ตรวจเสียงในเครื่องไม่สำเร็จ ตรวจสอบ faster-whisper และโมเดลที่ติดตั้ง');
    } finally {
      if (child.exitCode===null) child.kill();
    }
  }
  return windows.map(w=>cache[key(w)]);
}
