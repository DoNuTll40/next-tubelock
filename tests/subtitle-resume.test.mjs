import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import path from 'node:path';
import * as cp from '../src/lib/subtitleCheckpoint.mjs';
import * as progress from '../scripts/subtitle-progress.mjs';
import { speechChunks, alignSpeech } from '../scripts/speech-windows.mjs';
import { recoverSpeech, activityProbes, speechGaps } from '../scripts/recover-speech.mjs';
import * as quality from '../scripts/subtitle-quality.mjs';
import * as review from '../scripts/subtitle-review.mjs';
import { offlineReview } from '../scripts/offline-subtitles.mjs';
import * as meaning from '../scripts/subtitle-meaning.mjs';
import { TRANSCRIBE_MODEL, throttleInterjectionStreaks, transcribeWithAutoSplit } from '../scripts/gemini-transcribe.js';
import { cuesToSrt, fitGeneratedCueTiming } from '../src/lib/subtitleUtils.js';

// The worker starts a real workflow on import. Isolate its entry points and
// exercise actual checkpoint decisions, timing, recovery and translation scheduling.
const source = readFileSync(new URL('../scripts/audio-subtitle-worker.js', import.meta.url), 'utf8');
function load(names, deps, code = source) {
  const functions = names.map(name => {
    const match = code.match(new RegExp('^(?:export )?((?:async )?function ' + name + '\\([^]*?^\\})', 'm'));
    assert.ok(match, name);
    return match[1];
  });
  return compileFunction(functions.join('\n') + '\nreturn {' + names.join(',') + '}', Object.keys(deps))(...Object.values(deps));
}
const quota = () => Object.assign(Error('HTTP 429'), { httpStatus: 429, isDailyQuotaExceeded: true });
const logger = { log: async () => {} };

test('progress labels use the current stage even when ASR has finished', () => {
  const meta = { completedChunks: 4, totalChunks: 4, recoveryDone: 1, recoveryTotal: 2, translatedCues: 65, translationTotal: 130 };
  assert.equal(cp.subtitleProgressLabel(meta), 'กำลังถอดเสียง (4/4)');
  assert.equal(cp.subtitleProgressLabel({ ...meta, phase: 'recovery' }), 'กำลังตรวจเสียง (1/2)');
  assert.equal(cp.subtitleProgressLabel({ ...meta, phase: 'translate' }, true), 'พักรอโควตา · แปลไทย (65/130)');
  assert.equal(cp.subtitleProgressLabel({ ...meta, phase: 'upload' }), 'กำลังบันทึกซับ');
});
const intervals = [[1000, 2500], [20000, 21500], [40000, 41500]];
const cue = (i) => ({ startMs: intervals[i][0], endMs: intervals[i][1], text: 'line ' + i });
function fixture() {
  const f = { calls: [], writes: [], prompts: [], run: {}, vad: intervals, mode: 'resume', audioId: 'mp3' };
  f.start = async (prompt = '', language = 'en') => {
    const deps = {
      ...cp, ...progress, ...quality, ...review, ...meaning, offlineReview, process:{env:{}}, activityProbes, speechGaps, speechChunks, alignSpeech, throttleInterjectionStreaks, fitGeneratedCueTiming, cuesToSrt,
      TRANSCRIBE_MODEL, ASR_CHUNK_SECONDS: 180, GEMINI_API_KEY: 'test', TRANSLATE_MODEL: 'translator',
      SUBTITLE_THAI_TRANSLATE_PROMPT: 'base', TRANSLATE_CONCURRENCY: 3, RESUME_MODE: f.mode,
      formatDurationShort: String, stripSpeakerTags: String, localizeThaiSpeakerTags: String,
      getGraphFile: async () => {
        if (f.readError) throw f.readError;
        return f.saved ? { json: async () => JSON.parse(f.saved) } : null;
      },
      detectSpeech: async () => { f.calls.push('vad'); return { intervals: f.vad, activity: f.activity || [] }; },
      saveSubtitleMeta: async () => {},
      saveSubtitleCheckpointToOneDrive: async (drive, folder, temp, snapshot) => {
        if (f.writeError?.(snapshot)) throw Error('offline');
        f.saved = JSON.stringify(snapshot);
        f.writes.push(snapshot.phase);
      },
      buildAsrAudioChunks: async (path, dir, duration, log, { ranges, skipChunkIndexes }) =>
        ranges.map((r, i) => ({ ...r, index: i + 1, total: ranges.length, skipped: skipChunkIndexes.has(i + 1) })),
      transcribeWithAutoSplit: async ({ startSec }) => {
        const i = intervals.findIndex(([start]) => start >= startSec * 1000);
        f.calls.push('asr' + i);
        if (f.stop === 'asr' + i) throw quota();
        return f.omit === i ? [] : [cue(i)];
      },
      recoverSpeech: options => recoverSpeech({ ...options, listenOverride: async (group, gain) => {
        f.calls.push('gain' + gain);
        if (f.stop === 'gain' + gain) throw quota();
        if (f.answer) return f.answer(group, gain);
        return [cue(f.omit)];
      } }),
      translateCuesToThaiWithGemini: async (items, lang, model, custom) => {
        f.calls.push('translate');
        f.prompts.push(custom);
        if (f.stop === 'translate') throw quota();
        return items.map(c => ({ ...c, text: f.translateText?.(c) || 'แปลไทย' }));
      },
    };
    const { generateSubtitlesWithGemini } = load(['loadSubtitleCheckpointFromOneDrive', 'generateSubtitlesWithGemini'], deps);
    return generateSubtitlesWithGemini('mock', { code: language, bcp47: language, isThai: language === 'th' }, prompt, 'tmp', 60, logger,
      { driveId: 'drive', streamFolderId: 'folder', vidNum: 8, jobId: 'job', audioId: f.audioId, run: f.run, existing: f.existing });
  };
  return f;
}

test('resume across ASR, recovery gain, translation and upload never replays acknowledged calls', async () => {
  const f = fixture();
  f.omit = 1;
  f.stop = 'asr2';
  await assert.rejects(f.start('saved prompt'), { httpStatus: 429 });
  assert.equal(f.run.meta.completedChunks, 2);
  f.vad = [];
  f.stop = 'gain22';
  await assert.rejects(f.start(), { httpStatus: 429 });
  assert.equal(f.run.meta.phase, 'recovery');
  assert.equal(f.run.meta.recoveryDone, 0);
  f.stop = 'translate';
  await assert.rejects(f.start(), { httpStatus: 429 });
  assert.equal(f.run.meta.recoveryDone, 1);
  assert.equal(f.run.meta.recoveredCount, 1);
  assert.equal(f.run.meta.phase, 'translate');
  f.stop = null;
  const result = await f.start();
  assert.equal(result.totalCues, 3);
  assert.equal(f.run.meta.phase, 'upload');
  assert.equal(f.run.meta.translatedCues, 3);
  assert.deepEqual(await f.start(), result);
  assert.deepEqual(f.calls, ['vad', 'asr0', 'asr1', 'asr2', 'asr2', 'gain18', 'gain22', 'gain22', 'translate', 'translate']);
  assert.deepEqual(f.prompts, ['saved prompt', 'saved prompt']);
});

test('Thai output and gap-only repair retain existing text and never translate Thai', async () => {
  const f = fixture();
  const result = await f.start('', 'th');
  assert.equal(result.originalSrt, result.thaiSrt);
  assert.equal(f.calls.includes('translate'), false);
  const repair = fixture();
  repair.existing = { original: intervals.map((_, i) => cue(i)), tracks: [{ lang: 'th' }] };
  const repaired = await repair.start('', 'th');
  assert.equal(repaired.originalSrt, result.originalSrt);
  assert.match(repair.run.file, /^subtitle_gaps_/);
  assert.deepEqual(repair.calls, ['vad']);
});

test('activity-only audio uses consensus and resumes at the missing gain including after upload', async () => {
  const f = fixture();
  f.vad = [];
  f.activity = [[1000,2500]];
  f.answer = () => [cue(0)];
  f.stop = 'gain18';
  await assert.rejects(f.start(), { httpStatus: 429 });
  f.activity = [];
  f.stop = null;
  const result = await f.start();
  assert.equal(result.totalCues,1);
  assert.equal(result.quality.count,0);
  assert.deepEqual(await f.start(), result);
  assert.deepEqual(f.calls,['vad','gain6','gain18','gain18','translate']);
});

test('unverified background activity is reported and never becomes a caption', async () => {
  const f = fixture();
  f.activity = [[9000,10900]];
  f.answer = (_,gain) => [{startMs:9100,endMs:10600,text:String(gain)}];
  const result = await f.start();
  assert.equal(result.totalCues,3);
  assert.deepEqual(result.quality.issues,[{kind:'activity', startMs:9000,endMs:10900}]);
  assert.deepEqual(f.calls.slice(-3),['gain6','gain18','translate']);
});

test('repair replaces only confirmed fragments, gaps preserves both tracks and skips translation', async () => {
  for (const repair of [false,true]) {
    const f = fixture();
    const original = ['い','ち','はい。'].map((text,i) => ({...cue(i),text}));
    const thai = ['สม','บัติ','ค่ะ'].map((text,i) => ({...cue(i),text}));
    f.existing = { original, thai, tracks: [{lang:'ja'},{lang:'th'}], repair };
    f.answer = g => [{ startMs:g.start,endMs:g.end,text:'いいです。' }];
    const result = await f.start('','ja');
    assert.equal(result.quality.replaced,repair ? 2 : 0);
    assert.ok(result.thaiSrt.trimEnd().endsWith('ค่ะ'));
    assert.equal(result.thaiSrt.includes('สม'),!repair);
    assert.equal(result.originalSrt.includes('いいです。'),repair);
    assert.equal(f.calls.includes('translate'),repair);
    assert.equal(f.calls.some(c=>c.startsWith('asr')),false);
    const calls = f.calls.length;
    assert.deepEqual(await f.start('','ja'),result);
    assert.equal(f.calls.length,calls);
  }
});

test('repair translates a joined word only, preserving other Thai cues and upload resume', async () => {
  const f = fixture();
  f.vad = [[4423,5024],[6854,7968],[10000,11000]];
  const original = ['気持','ちいい。','はい。'].map((text,i) => ({
    startMs:f.vad[i][0],endMs:f.vad[i][1],text,
  }));
  const thai = ['ความ','รู้สึก','ค่ะ'].map((text,i) => ({...original[i],text}));
  f.existing = {original,thai,tracks:[{lang:'ja'},{lang:'th'}],repair:true};
  const result = await f.start('','ja');
  assert.equal(result.quality.joinedWords,1);
  assert.equal(result.totalCues,2);
  assert.ok(result.thaiSrt.trimEnd().endsWith('ค่ะ'));
  assert.equal(f.run.meta.translatedCues,1);
  assert.deepEqual(await f.start('','ja'),result);
  assert.deepEqual(f.calls,['vad','translate']);
});

test('targeted repair keeps other cues, handles the Thai gloss and resumes without retranslating', async () => {
  const f=fixture();
  f.existing={original:[cue(0),cue(2)],thai:[{...cue(0),text:'수고하셨습니다 (เหนื่อยหน่อยนะ)'},{...cue(2),text:'จบ'}],
    tracks:[{lang:'ja'},{lang:'th'}],targets:[{kind:'activity',startMs:20000,endMs:21500}]};
  f.answer=()=>[{...cue(1),text:'こんにちは'}];
  f.stop='gain9';
  await assert.rejects(f.start('','ja'),{httpStatus:429});
  f.stop=null;
  const result=await f.start('','ja');
  assert.equal(result.quality.reviewed[0].coveredMs,1500);
  assert.match(result.thaiSrt,/เหนื่อยหน่อยนะ/);
  assert.doesNotMatch(result.thaiSrt,/수고/);
  assert.equal(result.totalCues,3);
  assert.equal(f.run.archive.data.audit.decisions.length,1);
  assert.deepEqual(await f.start('','ja'),result);
  assert.deepEqual(f.calls,['vad','gain0','gain9','gain9','translate']);
});

test('worker offline mode replays an upload checkpoint without ASR or translation even with an empty archive',async()=>{
  const f=fixture();
  const targets=[{kind:'activity',startMs:20000,endMs:21500}];
  f.existing={original:[cue(0),cue(2)],thai:[{...cue(0),text:'เริ่ม'},{...cue(2),text:'จบ'}],
    tracks:[{lang:'ja'},{lang:'th'}],targets,offline:true,prior:{count:1,issues:targets}};
  const result=await f.start('','ja');
  assert.equal(result.quality.offline.checked,1);
  assert.equal(result.quality.offline.providerRequests,0);
  assert.equal(f.run.meta.offline,true);
  assert.equal(f.run.meta.phase,'upload');
  assert.deepEqual(await f.start('','ja'),result);
  assert.deepEqual(f.calls,['vad']);
  assert.equal(f.run.archive.data.audit.decisions.length,1);
});

test('meaning review accepts a clean warning list and resumes with no model calls',async()=>{
  const f=fixture();
  const original=[cue(0)],thai=[{...cue(0),text:'สวัสดี'}];
  f.existing={original,thai,tracks:[{lang:'ja'},{lang:'th'}],targets:[],offline:true,meaning:true,
    prior:{count:0,issues:[],trackSignature:progress.signature([cuesToSrt(original),cuesToSrt(thai)])}};
  const result=await f.start('','ja');
  assert.equal(result.quality.meaning.checked,1);
  assert.equal(f.run.meta.meaningReview,true);
  assert.deepEqual(await f.start('','ja'),result);
  assert.deepEqual(f.calls,['vad']);
  assert.equal(f.run.archive.data.audit.meaning.rows.length,1);
});

test('only untranslated lines are rechecked, persisted and skipped during publication resume', async () => {
  const f=fixture();
  let seen=0;
  f.translateText=c=>{
    seen++;
    return c.startMs===20000 && seen<4 ? 'ยังมี 日本語' : 'แปลแล้ว';
  };
  const result=await f.start();
  assert.equal(seen,4);
  assert.equal(JSON.parse(f.saved).languageFixes.translation.texts.length,1);
  assert.deepEqual(await f.start(),result);
  assert.equal(seen,4);
});

test('changed language, prompt, audio, identity, missing cues and invalid timing preserve the original file', async () => {
  const f = fixture();
  await f.start('first');
  const saved = f.saved;
  const n = f.writes.length;
  const incompatible = { code: 'CHECKPOINT_INCOMPATIBLE' };
  await assert.rejects(f.start('other'), incompatible);
  await assert.rejects(f.start('', 'ja'), incompatible);
  f.audioId = 'other';
  await assert.rejects(f.start(), incompatible);
  f.audioId = 'mp3';
  for (const corrupt of [c => c.videoId++, c => delete c.chunks[1].cues, c => c.ranges[2].endSec = 62,
    c => c.chunks[1].cues[0].startMs = -1, c => c.intervals = [], c => c.translation.key = 'stale']) {
    const data = JSON.parse(saved);
    corrupt(data);
    f.saved = JSON.stringify(data);
    await assert.rejects(f.start(), incompatible);
  }
  assert.equal(f.writes.length, n);
});

test('503, invalid JSON and unexpected 404 stop before ASR; fresh with no speech keeps old data', async () => {
  const f = fixture();
  f.readError = Error('HTTP 503');
  await assert.rejects(f.start(), { code: 'CHECKPOINT_READ' });
  f.readError = null;
  f.saved = '{';
  await assert.rejects(f.start(), { code: 'CHECKPOINT_INCOMPATIBLE' });
  f.saved = null;
  f.run.meta = { hasCheckpoint: true, checkpointFile: cp.SUBTITLE_CHECKPOINT_FILE };
  await assert.rejects(f.start(), { code: 'CHECKPOINT_INCOMPATIBLE' });
  f.saved = 'old';
  f.mode = 'fresh';
  f.vad = [];
  await assert.rejects(f.start(), /ไม่พบเสียงพูด/);
  assert.equal(f.saved, 'old');
  assert.deepEqual(f.calls, ['vad']);
});

test('failed writes expose only the most recent acknowledged progress and halt AI work', async () => {
  const f = fixture();
  f.writeError = () => true;
  await assert.rejects(f.start(), { code: 'CHECKPOINT_WRITE' });
  assert.equal(f.run.meta, undefined);
  f.writeError = c => c.completedChunks === 2;
  await assert.rejects(f.start(), { code: 'CHECKPOINT_WRITE' });
  assert.equal(f.run.meta.completedChunks, 1);
  assert.equal(JSON.parse(f.saved).completedChunks, 1);
  assert.equal(f.calls.includes('asr2'), false);
});

test('legacy completed cues survive a changed VAD result', async () => {
  const f = fixture();
  const ranges = speechChunks(intervals, 60, 180);
  const old = cp.createEmptyCheckpoint({ videoId: 8, model: TRANSCRIBE_MODEL, chunkSeconds: 180,
    sourceLanguage: 'en', audioDurationSec: 60, totalChunks: 3 });
  delete old.ranges;
  ranges.forEach((range, i) => old.chunks[i + 1] = { ...range, cues: [cue(i)] });
  f.saved = JSON.stringify(old);
  f.vad = intervals.slice(1);
  assert.equal((await f.start()).totalCues, 3);
  assert.deepEqual(f.calls, ['vad', 'translate']);
});

test('ASR auto-split saves the completed child before a quota interruption', async () => {
  const calls = [];
  let saved;
  const run = splitState => transcribeWithAutoSplit({
    startSec: 0, endSec: 60, minSplitSec: 20, splitState, saveSplit: async () => { saved = structuredClone(splitState); },
    readAudio: async () => 'parent', sliceSubChunk: async s => ({ readAudio: async () => s }),
    transcribe: async id => {
      calls.push(id);
      if (id === 'parent') throw Object.assign(Error(), { transcriptionStatus: 'incomplete' });
      if (calls.length === 3) throw quota();
      return [cue(id ? 1 : 0)];
    },
  });
  await assert.rejects(run({}), { httpStatus: 429 });
  assert.deepEqual(await run(saved), [cue(0), cue(1)]);
  assert.deepEqual(calls, ['parent', 0, 30, 30]);
});

test('parallel translations drain in-flight saves, resume split children and return original order', async () => {
  const pending = Array.from({ length: 195 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text: String(i) }));
  let durable, writing = false, resume = false;
  const calls = [];
  const run = checkpoint => progress.translateSaved({
    checkpoint, pending, concurrency: 3, logger, model: 'm', language: 'en', prompt: 'p',
    save: progress.checkpointWriter(checkpoint, async data => {
      assert.equal(writing, false);
      writing = true;
      await new Promise(resolve => setTimeout(resolve, 2));
      durable = JSON.parse(JSON.stringify(data));
      writing = false;
    }, () => {}),
    translate: async batch => {
      const start = Number(batch[0].text);
      calls.push([start, batch.length]);
      if (!start && batch.length === 65) throw Error('invalid response');
      if (start === 32 && !resume) throw quota();
      if (start === 65) await new Promise(resolve => setTimeout(resolve, 30));
      return batch;
    },
  });
  await assert.rejects(run({}), { httpStatus: 429 });
  assert.equal(durable.translation.done, 2);
  calls.length = 0;
  resume = true;
  assert.deepEqual(await run(durable), pending);
  assert.deepEqual(calls, [[32, 33]]);
});

test('checkpoint URLs stay private on cached playback responses including adult previews', () => {
  const service = readFileSync(new URL('../src/lib/videoSourceService.js', import.meta.url), 'utf8');
  const { formatSourceForClient } = load(['isPlaybackItem', 'formatSourceForClient'],
    { protectSourcePreviews: d => d, wrapWithWorkerCache: (_, url) => url }, service);
  const items = ['master.m3u8', cp.SUBTITLE_CHECKPOINT_FILE, 'subtitle_gaps_abc.json', 'subtitle_gaps_repair_def.json',
    review.archiveName(8,'mp3','ja')].map(name => ({ name }));
  for (const preview of [true, false]) {
    assert.deepEqual(formatSourceForClient({ items }, preview).items.map(i => i.name), ['master.m3u8']);
  }
});

test('publication requires the active job and a confirmed DB commit before checkpoint cleanup', async () => {
  for (const stop of ['upload', 'db', 'stale', 'cancelled', 'success']) {
    const events = [];
    const deps = {
      ...cp, path, VIDEO_ID: 8, SOURCE_LANGUAGE_ENV: 'th', CUSTOM_PROMPT: '', RESUME_MODE: 'resume',
      TRANSCRIBE_MODEL, TRANSLATE_MODEL: 'translator', createWorkerLogger: () => logger,
      process: { env: { SUBTITLE_JOB_ID: 'test-ai' }, exit: () => events.push('exit') },
      console: { error() {}, warn() {} },
      fs: { mkdirSync() {}, writeFileSync() {}, existsSync: () => false, promises: { stat: async () => ({ size: 100 }) } },
      sql: async (strings, ...values) => {
        const query = strings.join('?');
        if (query.includes('RETURNING id, subtitle_meta')) return [{ id: 8 }];
        if (query.includes('SELECT id FROM videos')) {
          assert.equal(values[1], 'test-ai');
          return stop === 'cancelled' ? [] : [{ id: 8 }];
        }
        if (query.includes("SET subtitle_status = 'ready'")) {
          events.push('db');
          if (stop === 'db') throw Error('Neon offline');
          return stop === 'stale' ? [] : [{ id: 8 }];
        }
        if (query.includes('subtitle_meta =')) {
          assert.match(query, /subtitle_job_id = \? AND subtitle_status = 'processing'/);
          const failed = JSON.parse(values[1]);
          assert.equal(failed.phase, 'upload');
          assert.equal(failed.hasCheckpoint, true);
          events.push('failed');
        }
        return [];
      },
      ensureAudioSubtitleColumns: async () => {}, getVideoLanguage: () => ({ code: 'th', isThai: true }),
      saveSubtitleMeta: async () => {}, getUserDriveId: async () => 'drive', ensureStreamFolder: async () => 'folder',
      getGraphFile: async () => ({ json: async () => ({ size: 100 }) }), downloadFileWithProgress: async () => {},
      canReuseSubtitleAudio: async () => true, prepareSubtitleAudio: async () => {}, probeMediaDuration: async () => 60,
      identifyAudio: async () => 'mp3', convertSrtToVtt: String, getGraphToken: async () => 'mock',
      generateSubtitlesWithGemini: async (a, b, c, d, e, g, { run }) => {
        run.file = cp.SUBTITLE_CHECKPOINT_FILE;
        run.meta = { hasCheckpoint: true, phase: 'upload' };
        return { isThai: true, detectedLangCode: 'th', thaiSrt: 'ไทย', originalSrt: 'ไทย', totalCues: 1 };
      },
      uploadSmallOrChunkedFile: async () => {
        events.push('upload');
        if (stop === 'upload') throw Error('OneDrive unavailable');
      },
      fetchWithRetry: async (url, options) => {
        assert.match(url, /subtitle_asr_checkpoint\.json/);
        events.push(options.method);
        return { ok: true };
      },
    };
    const worker = load(['main', 'assertSubtitleJob', 'deleteSubtitleCheckpointOnOneDrive'], deps);
    await worker.main();
    if (stop === 'success') assert.deepEqual(events, ['upload', 'upload', 'db', 'DELETE']);
    else {
      assert.deepEqual(events.slice(-2), ['failed', 'exit'], stop);
      assert.equal(events.includes('DELETE'), false);
      if (stop === 'cancelled') assert.equal(events.includes('upload'), false);
    }
  }
});

test('OneDrive must acknowledge the exact checkpoint byte count before success', async () => {
  let item, data;
  const { saveSubtitleCheckpointToOneDrive } = load(['saveSubtitleCheckpointToOneDrive'], {
    fs: { promises: { writeFile: async (file, json) => { data = json; } } }, path,
    assertSubtitleJob: async () => {}, uploadSmallOrChunkedFile: async () => item,
  });
  const persist = () => saveSubtitleCheckpointToOneDrive('d', 's', 'tmp', { text: 'ไทย' }, 'cp.json', 'job');
  await assert.rejects(persist(), /not confirmed/);
  item = { id: 'file', size: data.length };
  await assert.rejects(persist(), /not confirmed/);
  item.size = Buffer.byteLength(data);
  await persist();
});
