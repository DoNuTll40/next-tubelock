import { signature, checkpointError } from './subtitle-progress.mjs';
import { checkTiming, summarizeIssues, untranslated } from './subtitle-review.mjs';
import { fragment, reviewTracks } from './subtitle-quality.mjs';
import { cuesToSrt } from '../src/lib/subtitleUtils.js';
import { readGeneratedTrack } from './recover-speech.mjs';

export const MEANING_VERSION = 'meaning-v1';
const normalize = text => text.normalize('NFKC').trim().toLowerCase();
const speaker = text => text.match(/^\[([MF]\d?)\]/)?.[1] || '';
const plain = text => normalize(text.replace(/^\[(?:M|F)\d?\]\s*/, '')).replace(/[。.!！]+$/u,'');
const clock = ({startMs,endMs}) => ({startMs,endMs});
const pair = (a,b) => [a.startMs,a.endMs,a.text,b.text];
const equalTime = (a,b) => a.startMs===b.startMs && a.endMs===b.endMs;
const requireValid = (ok,message) => { if (!ok) throw checkpointError(message); };

// A glossary constrains meaning, not exact wording. Never expand an ambiguous
// term into an action just because an adjacent line mentions one.
const terms = {
  ja: [
    ['掃除','ทำความสะอาด','ทั่วไป'], ['がてら','ถือโอกาสทำอีกอย่างไปด้วย','ภาษาพูด'],
    ['まんこ','หี','หยาบ'], ['チンコ','ควย','หยาบ'], ['初めて','ครั้งแรก','ทั่วไป'],
    ['お疲れ様','ขอบคุณที่ทำงานหนัก หรือคำทักทายหลังเลิกงาน','สุภาพ'],
    ['知ってる','รู้จักหรือรู้เรื่องนั้น','ภาษาพูด'], ['欲求不満','รู้สึกไม่สมหวังหรืออัดอั้น','ตามบริบท'],
  ],
  en: [['clean','ทำความสะอาด หรือสะอาด','ตามบริบท'],['first time','ครั้งแรก','ทั่วไป']],
};
const thaiWords=new Intl.Segmenter('th',{granularity:'word'});
const actions = [
  ['ดูด', /吸|しゃぶ|すって|すう|フェラ|掃除機/u, /\b(suck\w*|sip\w*|inhale\w*|vacuum\w*)\b/iu],
  ['เลีย', /舐|なめ|ナメ|ペロ|ぺろ|クンニ/u, /\blick\w*\b/iu],
  ['จูบ', /キス|口づけ|接吻|ちゅ/u, /\bkiss\w*\b/iu],
  ['ฆ่า', /殺|ころす|しとめ/u, /\b(kill\w*|murder\w*)\b/iu],
];

export function sourceChecks(source,i,lang) {
  const c=source[i], text=plain(c.text), reasons=[];
  if (/^zh/.test(lang) && /^\p{Script=Han}$/u.test(text)) {
    const adjacent=source.slice(Math.max(0,i-3),i+4);
    if (adjacent.some(x=>x!==c && Math.abs(x.startMs-c.startMs)<=24000 &&
      /^(舒服|厉害|厲害|便当|便當|喜欢|喜歡|谢谢|知道|什么|怎麼|怎么)$/u.test(
        x.startMs<c.startMs?plain(x.text)+text:text+plain(x.text)))) reasons.push('split-word');
  }
  if (fragment(c,lang,source[i-1],source[i+1]) || /^(?:\.\.\.|…|[?？]+)$/u.test(text))
    reasons.push('fragment');
  if (lang==='ja') {
    if (/掃除てら|(?:を|が|に|へ){2}|を[^。、！？\s]{1,9}を/u.test(text)) reasons.push('particle');
    if (/^(?:初|めて|なさい|だったり|けど|なので)$/u.test(text)) reasons.push('boundary');
    if (text==='初' && source.slice(i+1,i+4).some(x=>plain(x.text).startsWith('めて')))
      reasons.push('split-word');
  }
  if (lang==='ko' && /(?:은은|는는|을을|를를|에서에서)/u.test(text)) reasons.push('particle');
  if (/^zh\b/.test(lang) && /(?:的的|了了|把把|吗吗)/u.test(text)) reasons.push('particle');
  if (lang==='en' && /^(?:and|but|because|the|of)$/iu.test(text)) reasons.push('boundary');
  return reasons;
}

// Script hints only. Han alone cannot distinguish Chinese from Japanese.
export function cueLanguages(text,primary) {
  const hints=[];
  const kana=/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  if (kana) hints.push('ja');
  if (/\p{Script=Han}/u.test(text) && (!kana || /[这们吗说么]/u.test(text)))
    hints.push(/^zh/.test(primary)?'zh':primary==='ja'?'ja':'han');
  if (/[a-z]{2,}/i.test(text)) hints.push('en');
  return hints.length?hints:[primary];
}

export function translationGuide(source,lang) {
  const text=normalize(source.map(c=>c.text).join('\n'));
  const glossary=(terms[lang]||[]).filter(([term])=>text.includes(normalize(term)));
  const checks=source.map((c,i)=>({at:c.startMs,issues:sourceChecks(source,i,lang)}))
    .filter(q=>q.issues.length);
  const languages=source.map(c=>[c.startMs,cueLanguages(c.text,lang)])
    .filter(([,codes])=>codes.length>1 || codes[0]!==lang);
  return {glossary,checks,spoken:1,languages};
}

// Bound the extra context at long pauses and avoid repeating whole batches.
export function dialogueWindow(source,index,direction) {
  const lines=[];
  for(let i=index+direction;source[i] && lines.length<10;i+=direction) {
    const left=source[Math.min(i,i-direction)],right=source[Math.max(i,i-direction)];
    if(right.startMs-left.endMs>6000 || Math.abs(source[index].startMs-source[i].startMs)>30000) break;
    lines.push(source[i].text);
  }
  return direction<0 ? lines.reverse() : lines;
}

export function guidePrompt(guide,items) {
  if (!guide) return '';
  const times=new Set(items.map(c=>c.startMs));
  return [
    ...(guide.languages ? ['สังเกตการสลับภาษาและคำทับศัพท์ อย่าฝืนอ่านเป็นภาษาหลักหรือรวมคำข้ามช่วงเงียบ ภาษาที่อาจพบตามลำดับคิว '+JSON.stringify(items.map(c=>guide.languages.find(([ms])=>ms===c.startMs)?.[1]??null))] : []),
    ...(guide.spoken ? [
      'อ่านบททั้งช่วงและบริบทก่อนแปล แยกคนถาม คนตอบ และคนพูดแทรกจากป้ายและบทสนทนา รักษาน้ำเสียง ความสนิท สรรพนามและคำลงท้ายของแต่ละคนตามหลักฐาน',
      'ใช้ภาษาไทยที่พูดกันจริง เรียงคำใหม่ตามจังหวะไทย ละประธานที่เข้าใจกันได้ คงอารมณ์ คำลังเล คำย้ำและระดับความสุภาพ ถ้าเสียงตอบรับสั้นให้ดูว่ารับคำ เห็นด้วย หรือเพิ่งเข้าใจ',
      'ศัพท์ด้านล่างเป็นแนวความหมาย เลือกสำนวนตามฉาก อย่าแปลทับคำ รักษาคำตั้งมุกและจังหวะรับมุกหรือทวนคำ ห้ามแต่งมุกหรือใส่อัญประกาศครอบศัพท์ทุกครั้ง',
      'ก่อนตอบให้อ่านไทยต่อกันเป็นบทสนทนาในใจ ปรับคำแข็งและคำแปลติดรูปประโยคต้นฉบับ เช่น ถ้าพูดกันเอง อ๋อ อย่างนี้นี่เอง อาจใช้ อ๋อ งี้เอง ตรวจความหมายซ้ำ คงขอบเขตแต่ละ id และส่งเฉพาะผลแปล',
    ] : []),
    'ตรวจต้นฉบับกับคำแปลทีละคิว รักษาคำถาม คำปฏิเสธ ตัวเลข และผู้พูด ห้ามเดาเพศหรือเติมกริยาที่ต้นฉบับไม่มี',
    'คำที่พูดถึงการทำความสะอาดไม่ได้ระบุวิธี ห้ามเติมว่าเลียหรือดูดเอง อย่านำคำของผู้พูดอีกคนมาต่อกัน',
    'ใช้ความหมายและระดับภาษาสม่ำเสมอเมื่อบริบทตรงกัน ศัพท์ประกอบการแปล '+JSON.stringify(guide.glossary),
    'จุดที่ต้นฉบับอาจขาดคำ แปลเท่าที่แน่ใจ '+JSON.stringify(guide.checks.filter(q=>times.has(q.at))),
  ].join('\n');
}

function compare(a,b,lang) {
  const src=normalize(a.text), dst=b.text, reasons=[];
  if (dst.includes('[รอตรวจคำแปล]')) reasons.push('action');
  if (lang==='ja' || lang==='en') {
    const words=new Set([...thaiWords.segment(dst)].map(w=>w.segment));
    if (actions.some(([th,ja,en])=>words.has(th) && !(lang==='ja'?ja:en).test(src))) reasons.push('action');
    if ((lang==='ja'?/じゃない|ではない|ません|しない|できない/u:/\b(?:not|never|cannot)\b|n't\b/i).test(src.replace(/す(?:い|み)ません/gu,''))
        && !/ไม่|มิได้|เปล่า|ยัง|ห้าม|อย่า|ไร้|ไม่มี/u.test(dst)) reasons.push('negative');
    if (/[?？]\s*$/u.test(src) && !/[?？]|ไหม|มั้ย|เหรอ|หรือ|ไหน|อะไร|ใคร|ทำไม|ใช่ปะ|รึ/u.test(dst))
      reasons.push('question');
  }
  const numbers=t=>normalize(t).match(/\d+(?:[.,]\d+)?/g)||[];
  if (numbers(dst).some(n=>!numbers(src).includes(n))) reasons.push('number');
  const who=speaker(a.text);
  if ((who.startsWith('M') && /(?:ค่ะ|คะ)$/.test(dst)) || (who.startsWith('F') && /ครับ$/.test(dst)))
    reasons.push('speaker');
  if (lang==='ja' && /掃除/u.test(src) && !/สะอาด|ล้าง|เช็ด|กวาด|ถู|เก็บกวาด/u.test(dst)) reasons.push('term');
  return reasons;
}

// Context, including speaker turns and uncertainty, participates in the key.
// Identical short responses in different scenes are not a translation memory.
export function auditMeaning(source,thai,lang,audioId,cache={},notes={}) {
  const guide=translationGuide(source,lang);
  const glossary=new Map(), repeated=new Map();
  source.forEach((a,i)=>{
    const key=plain(a.text);
    if (key.length<4 || /[?？]/u.test(key)) return;
    const alternatives=repeated.get(key)||new Set();
    alternatives.add(plain(thai[i].text).replace(/(?:นะ)?(?:ครับ|ค่ะ|คะ)$/u,'').trim());
    repeated.set(key,alternatives);
  });
  for (const [k,set] of repeated) if (set.size>1) glossary.set(k,[...set]);
  let reused=0;
  const rows=source.map((a,i)=>{
    const b=thai[i], variants=glossary.get(plain(a.text))||[];
    const context=source.slice(Math.max(0,i-2),i+3).map((c,j)=>pair(c,thai[Math.max(0,i-2)+j]));
    const key=signature([MEANING_VERSION,'spoken-v2',audioId,lang,pair(a,b),context,source[i-3]?.text,source[i+3]?.text,variants,notes[i+1]]);
    if (cache[key]) reused++;
    else {
      const original=sourceChecks(source,i,lang), meaning=compare(a,b,lang);
      if (b.text.includes('[ฟังไม่ชัด]')) meaning.push('unclear');
      const spoken=plain(b.text);
      if (/^(?:อ๋อ *)?อย่างนี้นี่เอง$|^ถือโอกาส.+ไปด้วย$|แบบว่า มากเลย$/u.test(spoken) ||
        (/[“”]/u.test(spoken) && context.filter(row=>/[“”]/u.test(row[3])).length>=3))
        meaning.push('fluency');
      if (variants.length) meaning.push('consistency');
      if (notes[i+1]) original.push('listen');
      cache[key]={original,meaning};
    }
    return {...clock(a),cue:i+1,key,...cache[key]};
  });
  const issues=rows.filter(r=>r.original.length || r.meaning.length)
    .map(({key,...r})=>r);
  const summary={checked:rows.length,count:issues.length,issues,
    source:rows.filter(r=>r.original.length).length,translation:rows.filter(r=>r.meaning.length).length};
  return {rows,summary,guide,variants:[...glossary],reused};
}

// New jobs and local reviews use the same checks. Store the glossary and
// bilingual evidence only in the private archive, not public status metadata.
export function recordMeaning(checkpoint,source,thai,lang,notes={}) {
  const audit=checkpoint.audit??={requests:{},decisions:[]};
  const cache=audit.meaningCache??={};
  const result=audit.meaning=auditMeaning(source,thai,lang,checkpoint.audioId,cache,notes);
  return result.summary;
}

// Withhold only an ungrounded action on an explicit cleaning phrase.
// Ambiguous general-purpose dictionary hits stay advisory. Keep the raw
// provider response in the saved translation instead of buying a retry.
export function guardNewTranslation(cue,candidate,lang,previous) {
  const cleaning=lang==='ja'? /掃除|清掃/u.test(cue.text) :
    lang==='en' && /\bclean(?:s|ing|ed)?\b/i.test(cue.text);
  if (!cleaning || !compare(cue,candidate,lang).includes('action')) return candidate.text;
  return previous?.text || '[รอตรวจคำแปล]';
}

const safeText = t=>typeof t==='string' && t.trim() && t.length<=500 &&
  !/[<>\r\u0000]/u.test(t) && t.split('\n').length<=2 && !t.includes('[ฟังไม่ชัด]');

export function protectedCues(source,thai,reference,prior) {
  const locks=new Set(prior.meaning?.protectedCues||[]);
  if (prior.trackSignature===signature([cuesToSrt(source),cuesToSrt(thai)])) return locks;
  requireValid(reference?.length===2 && prior.trackSignature===signature(reference),
    'ซับเปลี่ยนไป ต้องเทียบกับฉบับที่ตรวจแล้วก่อน');
  const [a,b]=reference.map(readGeneratedTrack);
  requireValid(a.length===source.length && b.length===source.length,'จำนวนคิวเดิมเปลี่ยนไป');
  source.forEach((c,i)=>{
    if (!equalTime(a[i],c) || !equalTime(b[i],thai[i]) || c.text!==a[i].text || b[i].text!==thai[i].text)
      locks.add(i+1);
  });
  return locks;
}

// Remove portions already covered by a manual extension. An older signal
// duration belongs to the original interval and cannot be carried forward.
function residuals(q,source) {
  let parts=[q];
  for (const c of source) {
    if (c.startMs>=q.endMs) break;
    if (c.endMs<=q.startMs) continue;
    parts=parts.flatMap(p=>{
      if (c.startMs>=p.endMs || c.endMs<=p.startMs) return [p];
      const base={...p};
      delete base.signalMs;
      return [{...base,endMs:c.startMs},{...base,startMs:c.endMs}].filter(w=>w.endMs>w.startMs);
    });
  }
  return parts;
}

// No provider, no new timecodes. A source change additionally requires
// explicit listening confirmation. Bind both sides to the original cue.
export async function repairMeaning({existing,prior,checkpoint,language,durationMs,plan={},save,jobId,model}) {
  const source=structuredClone(existing.original), thai=structuredClone(existing.thai);
  const {intervals,activity,audioId,audit}=checkpoint,baseline=signature(existing.tracks);
  requireValid(language && language!=='th' && source.length && Array.isArray(prior?.issues) &&
    prior.count===prior.issues.length && (!Object.keys(plan).length || (plan.audioId===audioId && plan.baseline===baseline)),
    'ภาษา แผน หรือรายการตรวจไม่ตรงกับซับเดิม');
  reviewTracks(source,thai,durationMs,language,[],new Set());
  const locked=protectedCues(source,thai,plan.reference,prior);
  const edits=plan.edits||[], changed=new Set(), cache=audit.meaningCache??={};
  const version=signature([MEANING_VERSION,audioId,baseline,language,plan]);
  if (!checkpoint.meaningReview) {
    checkpoint.meaningReview={version,before:auditMeaning(source,thai,language,audioId,cache).rows};
    await save('recovery');
  }
  requireValid(checkpoint.meaningReview.version===version,'แผนตรวจความหมายเปลี่ยนระหว่างทำงาน');
  for (const edit of edits) {
    const n=edit.cue, i=n-1, a=source[i], b=thai[i];
    requireValid(Number.isSafeInteger(n) && a && !locked.has(n) && !changed.has(n) &&
      signature(pair(a,b))===edit.before && safeText(edit.thai) && !untranslated(edit.thai),
      'คิวถูกล็อก เปลี่ยนไป หรือมีคำแปลไม่ถูกต้อง');
    if (edit.source!==undefined) {
      requireValid(edit.listened===true && safeText(edit.source),'ต้องยืนยันคำแก้ต้นฉบับจากเสียง');
      a.text=edit.source;
    }
    b.text=edit.thai;
    requireValid(!compare(a,b,language).includes('action'),'คำแปลเพิ่มการกระทำที่ต้นฉบับไม่ได้ระบุ');
    requireValid((thai[i].text.match(/^\((?:ชาย|หญิง)(?: \d)?\)/gm)||[]).join()===
      (existing.thai[i].text.match(/^\((?:ชาย|หญิง)(?: \d)?\)/gm)||[]).join(),'ป้ายผู้พูดเปลี่ยนไป');
    changed.add(n);
  }
  const final=reviewTracks(source,thai,durationMs,language,[],new Set());
  const timing=checkTiming(source,thai,intervals,durationMs,()=>false,activity);
  const problems=[...final.issues,...timing.issues];
  for (const q of problems) {
    if (changed.has(source.findIndex(c=>equalTime(q,c))+1))
      requireValid(prior.issues.some(old=>old.kind===q.kind && equalTime(old,q)),'การแก้เพิ่มปัญหาเวลาอ่านหรือเศษคำ');
  }
  const carried=prior.issues.filter(q=>!['speed','timing','fragment','split'].includes(q.kind))
    .flatMap(q=>q.kind==='activity'?residuals(q,source):[q]);
  const issues=[...carried,...problems].sort((a,b)=>a.startMs-b.startMs);
  const originalSrt=cuesToSrt(source),thaiSrt=cuesToSrt(thai);
  const trackSignature=signature([originalSrt,thaiSrt]);
  requireValid(!plan.expected || plan.expected===trackSignature,'ผลซ่อมไม่ตรงกับฉบับทดสอบ');
  const notes=plan.notes??audit.history?.at(-1)?.meaning?.review?.notes??{};
  const meaning=recordMeaning(checkpoint,source,thai,language,notes);
  const sourceEdits=source.filter((c,i)=>c.text!==existing.original[i].text).length;
  const translated=thai.filter((c,i)=>c.text!==existing.thai[i].text).length;
  Object.assign(meaning,{sourceEdits,translated,changed:changed.size,protectedCues:[...locked],providerRequests:0});
  const quality=summarizeIssues({count:issues.length,issues,trackSignature,meaning},prior);
  audit.meaning.review={jobId,baseline,edits,notes,before:checkpoint.meaningReview.before};
  const pairs=audit.pairs??={};
  for (const n of changed) {
    const c=source[n-1];
    pairs[signature([audioId,language,c.startMs,c.endMs,c.text])]=thai[n-1].text;
  }
  checkpoint.quality={quality,timing,output:signature([source,thai])};
  await save('upload');
  return {quality,originalSrt,thaiSrt,totalCues:source.length,isThai:false,
    detectedLangCode:language,totalDurationSec:Math.round(durationMs/1000),modelSummary:model};
}
