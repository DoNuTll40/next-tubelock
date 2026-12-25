import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  MAX_RETRY_AFTER_WAIT_SEC,
  checkpointChunksMatchRanges,
  classifySubtitleError,
  createEmptyCheckpoint,
  flattenCheckpointCues,
  formatSubtitleClock,
  formatThaiCountdown,
  isCheckpointCompatible,
  isDailyQuotaExceeded,
  normalizeResumeMode,
  normalizeSpeechRanges,
  parseRetryAfterSeconds,
  readCheckpointRanges,
  reconstructRangesFromCheckpointChunks,
  resolveAsrCheckpointResume,
  summarizeCheckpoint,
} from '../src/lib/subtitleCheckpoint.mjs';
import { TRANSCRIBE_MODEL, transcribeAudio, transcribeWithAutoSplit, transcriptToCues } from '../scripts/gemini-transcribe.js';

test('parseRetryAfterSeconds handles numeric headers, HTTP dates, and Gemini JSON retryDelay', () => {
  const nowMs = Date.parse('2026-12-04T09:32:44.000Z');
  assert.equal(parseRetryAfterSeconds('80779', '', nowMs), 80779);
  assert.equal(parseRetryAfterSeconds('56', '', nowMs), 56);
  assert.equal(
    parseRetryAfterSeconds('Fri, 04 Dec 2026 09:34:44 GMT', '', nowMs),
    120
  );
  assert.equal(
    parseRetryAfterSeconds('', '{"error":{"details":[{"retryDelay":"80779.4s"}]}}', nowMs),
    80780
  );
  assert.equal(parseRetryAfterSeconds('', 'Quota exceeded. Please retry in 54.2s', nowMs), 55);
  assert.equal(parseRetryAfterSeconds('', '', nowMs), 0);
});

test('isDailyQuotaExceeded separates daily RPD exhaustion from short TPM bursts', () => {
  assert.equal(MAX_RETRY_AFTER_WAIT_SEC, 120);
  assert.equal(isDailyQuotaExceeded({ httpStatus: 429, retryAfterSec: 80779 }), true);
  assert.equal(isDailyQuotaExceeded({ httpStatus: 429, retryAfterSec: 60 }), false);
  assert.equal(
    isDailyQuotaExceeded({ httpStatus: 429, retryAfterSec: 0, errorText: 'GenerateRequestsPerDay exceeded' }),
    true
  );
  assert.equal(isDailyQuotaExceeded({ httpStatus: 503, retryAfterSec: 80779 }), false);
});

test('checkpoint compatibility, summary, and chronological cue merging work for long 43-chunk videos', () => {
  const cp = createEmptyCheckpoint({
    videoId: 923,
    model: TRANSCRIBE_MODEL,
    chunkSeconds: 300,
    sourceLanguage: 'ja',
    audioDurationSec: 12654,
    totalChunks: 43,
  });
  for (let i = 1; i <= 35; i++) {
    cp.chunks[String(i)] = {
      startSec: (i - 1) * 300,
      endSec: i * 300,
      cues: [{ startMs: (i - 1) * 300000 + 1000, endMs: (i - 1) * 300000 + 4000, text: `line-${i}` }],
    };
  }

  assert.equal(
    isCheckpointCompatible(cp, {
      model: TRANSCRIBE_MODEL,
      chunkSeconds: 300,
      sourceLanguage: 'ja',
      audioDurationSec: 12654.4,
      totalChunks: 43,
    }),
    true
  );
  // Changing spoken language or duration invalidates checkpoint
  assert.equal(
    isCheckpointCompatible(cp, {
      model: TRANSCRIBE_MODEL,
      chunkSeconds: 300,
      sourceLanguage: 'en',
      audioDurationSec: 12654,
      totalChunks: 43,
    }),
    false
  );
  assert.equal(
    isCheckpointCompatible(cp, {
      model: TRANSCRIBE_MODEL,
      chunkSeconds: 300,
      sourceLanguage: 'ja',
      audioDurationSec: 9000,
      totalChunks: 43,
    }),
    false
  );

  const summary = summarizeCheckpoint(cp, 43, 12654);
  assert.equal(summary.completedChunks, 35);
  assert.equal(summary.totalChunks, 43);
  assert.equal(summary.nextChunkIndex, 36);
  assert.equal(summary.remainingChunks, 8);
  assert.equal(summary.completedDurationSec, 10500);
  assert.equal(summary.cuesCount, 35);
  assert.equal(summary.percent, 81);
  assert.equal(formatSubtitleClock(summary.completedDurationSec), '2:55:00');
  assert.equal(formatThaiCountdown(80779), '22 ชม. 27 นาที');

  const merged = flattenCheckpointCues(cp, 43);
  assert.equal(merged.length, 35);
  assert.equal(merged[0].text, 'line-1');
  assert.equal(merged[34].text, 'line-35');
});

test('classifySubtitleError produces paused_quota with exact reset time and resume instructions for 429 daily quota', () => {
  const nowMs = Date.parse('2026-12-04T09:32:44.000Z');
  const err = new Error('Gemini Transcribe HTTP 429: Resource has been exhausted');
  err.httpStatus = 429;
  err.retryAfterSec = 80779;
  err.isDailyQuotaExceeded = true;
  err.model = TRANSCRIBE_MODEL;

  const { subtitleStatus, issue } = classifySubtitleError(
    err,
    {
      phase: 'asr',
      model: TRANSCRIBE_MODEL,
      chunkIndex: 36,
      totalChunks: 43,
      chunkRange: '2:55:00–3:00:00',
      completedChunks: 35,
      completedDurationSec: 10500,
      totalDurationSec: 12654,
      hasCheckpoint: true,
    },
    nowMs
  );

  assert.equal(subtitleStatus, 'paused_quota');
  assert.equal(issue.code, 'QUOTA_DAILY_EXCEEDED');
  assert.equal(issue.httpStatus, 429);
  assert.equal(issue.failedChunkIndex, 36);
  assert.equal(issue.retryAfterSec, 80779);
  assert.equal(issue.retryAvailableAt, new Date(nowMs + 80779 * 1000).toISOString());
  assert.equal(issue.canResume, true);
  assert.match(issue.recommendedAction, /36\/43/);
  assert.equal(normalizeResumeMode('fresh'), 'fresh');
  assert.equal(normalizeResumeMode('anything-else'), 'resume');
});

test('classifySubtitleError marks translation failure with preserved ASR checkpoint as resumable', () => {
  const { subtitleStatus, issue } = classifySubtitleError(
    new Error('แปล ชุด 12/20 ไม่สำเร็จ: HTTP 503'),
    {
      phase: 'translate',
      model: 'gemini-4-neon',
      totalChunks: 43,
      completedChunks: 43,
      hasCheckpoint: true,
    }
  );
  assert.equal(subtitleStatus, 'failed');
  assert.equal(issue.code, 'TRANSLATE_ERROR');
  assert.equal(issue.canResume, true);
  assert.match(issue.recommendedAction, /Checkpoint/);
});

test('transcribeAudio propagates structured daily-quota 429 metadata and cleans up uploaded file', async () => {
  const calls = [];
  const fakeRequest = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET' });
    if (url.includes('/upload/v1beta/files')) {
      return new Response('', {
        status: 200,
        headers: { 'x-goog-upload-url': 'https://example.test/upload-session' },
      });
    }
    if (url === 'https://example.test/upload-session') {
      return new Response(
        JSON.stringify({ file: { uri: 'https://example.test/files/f1', name: 'files/f1', mimeType: 'audio/mpeg' } }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(
        JSON.stringify({ error: { message: 'Quota exceeded for GenerateRequestsPerDay' } }),
        { status: 429, headers: { 'Retry-After': '80779' } }
      );
    }
    return new Response('', { status: 200 });
  };

  await assert.rejects(
    () => transcribeAudio(Buffer.from('fake-mp3'), 0, 'test-key', fakeRequest, { languageCode: 'ja-JP' }),
    (err) => {
      assert.equal(err.httpStatus, 429);
      assert.equal(err.retryAfterSec, 80779);
      assert.equal(err.isDailyQuotaExceeded, true);
      assert.equal(err.model, TRANSCRIBE_MODEL);
      return true;
    }
  );
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1beta/files/f1')));
});

test('incomplete transcriptions carry partial cues and auto-split dense chunks cleanly without swallowing quota errors', async () => {
  assert.throws(
    () =>
      transcriptToCues(
        {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          steps: [
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: 'はい',
                  annotations: [{ type: 'word_info', text: 'はい', start_offset: '1.0s', end_offset: '1.4s' }],
                },
              ],
            },
          ],
        },
        7200000
      ),
    (err) => {
      assert.equal(err.transcriptionStatus, 'incomplete');
      assert.match(err.message, /incomplete.*max_output_tokens/);
      assert.deepEqual(err.partialCues, [{ startMs: 7201000, endMs: 7201400, text: 'はい' }]);
      return true;
    }
  );

  const splits = [];
  const fallbacks = [];
  const cleaned = [];
  const cues = await transcribeWithAutoSplit({
    startSec: 7200,
    endSec: 8100,
    minSplitSec: 200,
    readAudio: async () => Buffer.from('chunk-900s'),
    sliceSubChunk: async (s, e) => ({
      readAudio: async () => Buffer.from(`${s}-${e}`),
      cleanup: async () => { cleaned.push(`${s}-${e}`); },
    }),
    transcribe: async (audio, offsetMs) => {
      const label = audio.toString();
      if (label === 'chunk-900s' || label === '7650-8100') {
        const err = new Error('Transcription status: incomplete');
        err.transcriptionStatus = 'incomplete';
        err.partialCues = [];
        throw err;
      }
      if (label === '7875-8100') {
        const err = new Error('Transcription status: incomplete');
        err.transcriptionStatus = 'incomplete';
        err.partialCues = [{ startMs: offsetMs + 500, endMs: offsetMs + 1500, text: 'partial-ok' }];
        throw err;
      }
      return [{ startMs: offsetMs + 1000, endMs: offsetMs + 2000, text: `ok-${label}` }];
    },
    onSplit: (info) => splits.push(info),
    onPartialFallback: (info) => fallbacks.push(info),
  });

  assert.equal(splits.length, 2);
  assert.equal(fallbacks.length, 1);
  assert.deepEqual(cues.map((c) => c.text), ['ok-7200-7650', 'ok-7650-7875', 'partial-ok']);
  assert.equal(cleaned.length, 4);

  // Quota errors must still propagate immediately without splitting.
  await assert.rejects(
    () =>
      transcribeWithAutoSplit({
        startSec: 0,
        endSec: 900,
        readAudio: async () => Buffer.from('x'),
        sliceSubChunk: async () => { throw new Error('should not split on 429'); },
        transcribe: async () => {
          const err = new Error('HTTP 429');
          err.httpStatus = 429;
          throw err;
        },
      }),
    /HTTP 429/
  );
});

function makeRanges(count, { shiftSec = 0, durationSec = 12 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    startSec: Number((shiftSec + index * durationSec).toFixed(3)),
    endSec: Number((shiftSec + (index + 1) * durationSec).toFixed(3)),
  }));
}

function fillCheckpointChunks(checkpoint, ranges, completedCount) {
  for (let i = 1; i <= completedCount; i++) {
    const range = ranges[i - 1];
    checkpoint.chunks[String(i)] = {
      startSec: range.startSec,
      endSec: range.endSec,
      cues: [{ startMs: Math.round(range.startSec * 1000) + 100, endMs: Math.round(range.startSec * 1000) + 900, text: `cue-${i}` }],
    };
  }
  checkpoint.completedChunks = completedCount;
  return checkpoint;
}

const RESUME_CONTEXT = {
  model: TRANSCRIBE_MODEL,
  chunkSeconds: 180,
  sourceLanguage: 'ja',
  audioDurationSec: 6064,
};

test('createEmptyCheckpoint persists normalized speech ranges for later resume', () => {
  const ranges = makeRanges(4);
  const checkpoint = createEmptyCheckpoint({
    videoId: 996,
    model: TRANSCRIBE_MODEL,
    chunkSeconds: 180,
    sourceLanguage: 'ja',
    audioDurationSec: 6064,
    totalChunks: 4,
    ranges,
  });

  assert.deepEqual(checkpoint.ranges, ranges);
  assert.equal(checkpoint.totalChunks, 4);
  assert.deepEqual(normalizeSpeechRanges(checkpoint.ranges), ranges);
  assert.equal(normalizeSpeechRanges([{ startSec: 4, endSec: 4 }]), null);
  assert.equal(normalizeSpeechRanges([{ startSec: 8, endSec: 12 }, { startSec: 10, endSec: 14 }]), null);
});

test('resume reuses saved checkpoint ranges even when fresh VAD returns different windows', () => {
  const savedRanges = makeRanges(104, { durationSec: 58.3 });
  const freshRanges = makeRanges(103, { shiftSec: 0.4, durationSec: 58.8 });
  const checkpoint = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: savedRanges.length,
      ranges: savedRanges,
    }),
    savedRanges,
    67
  );

  const plan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: checkpoint,
    freshRanges,
    ...RESUME_CONTEXT,
  });

  assert.equal(plan.action, 'resume');
  assert.equal(plan.reusedSavedRanges, true);
  assert.equal(plan.preserveExisting, false);
  assert.equal(plan.totalChunks, 104);
  assert.deepEqual(plan.ranges, savedRanges);
  assert.notEqual(plan.ranges.length, freshRanges.length);
  assert.equal(summarizeCheckpoint(plan.checkpoint, plan.totalChunks, 6064).nextChunkIndex, 68);
  assert.equal(checkpointChunksMatchRanges(plan.checkpoint, plan.ranges), true);
  assert.equal(checkpointChunksMatchRanges(plan.checkpoint, freshRanges), false);
});

test('legacy checkpoints without ranges still resume when fresh VAD windows match completed chunks', () => {
  const freshRanges = makeRanges(8);
  const legacy = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: freshRanges.length,
    }),
    freshRanges,
    5
  );
  delete legacy.ranges;

  assert.equal(readCheckpointRanges(legacy), null);
  const plan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: legacy,
    freshRanges,
    ...RESUME_CONTEXT,
  });

  assert.equal(plan.action, 'resume');
  assert.equal(plan.reusedSavedRanges, false);
  assert.equal(plan.preserveExisting, false);
  assert.deepEqual(plan.ranges, freshRanges);
  assert.equal(summarizeCheckpoint(plan.checkpoint, plan.totalChunks).completedChunks, 5);
});

test('legacy incomplete checkpoints without ranges are preserved when fresh VAD windows drift', () => {
  const originalRanges = makeRanges(104, { durationSec: 58.3 });
  const driftedRanges = makeRanges(103, { shiftSec: 0.4, durationSec: 58.8 });
  const legacy = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: originalRanges.length,
    }),
    originalRanges,
    67
  );
  delete legacy.ranges;

  const plan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: legacy,
    freshRanges: driftedRanges,
    ...RESUME_CONTEXT,
  });

  assert.equal(plan.action, 'preserve');
  assert.equal(plan.preserveExisting, true);
  assert.equal(summarizeCheckpoint(plan.checkpoint, plan.checkpoint.totalChunks).completedChunks, 67);
});

test('complete legacy checkpoints can reconstruct ranges from saved chunk boundaries', () => {
  const originalRanges = makeRanges(6);
  const driftedRanges = makeRanges(5, { shiftSec: 1 });
  const legacy = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: originalRanges.length,
    }),
    originalRanges,
    originalRanges.length
  );
  delete legacy.ranges;

  assert.deepEqual(reconstructRangesFromCheckpointChunks(legacy), originalRanges);
  const plan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: legacy,
    freshRanges: driftedRanges,
    ...RESUME_CONTEXT,
  });

  assert.equal(plan.action, 'resume');
  assert.equal(plan.reusedSavedRanges, true);
  assert.deepEqual(plan.ranges, originalRanges);
  assert.equal(summarizeCheckpoint(plan.checkpoint, plan.totalChunks).remainingChunks, 0);
});

test('fresh and gaps modes ignore saved checkpoint ranges and keep newly computed windows', () => {
  const savedRanges = makeRanges(104);
  const freshRanges = makeRanges(103, { shiftSec: 0.25 });
  const checkpoint = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: savedRanges.length,
      ranges: savedRanges,
    }),
    savedRanges,
    67
  );

  for (const resumeMode of ['fresh', 'gaps', 'FORCE']) {
    const plan = resolveAsrCheckpointResume({
      resumeMode,
      existingCheckpoint: checkpoint,
      freshRanges,
      ...RESUME_CONTEXT,
    });
    if (resumeMode === 'fresh') {
      assert.equal(plan.action, 'fresh');
      assert.equal(plan.checkpoint, null);
      assert.deepEqual(plan.ranges, freshRanges);
    } else if (resumeMode === 'gaps') {
      assert.equal(plan.action, 'start');
      assert.equal(plan.checkpoint, null);
      assert.deepEqual(plan.ranges, freshRanges);
    } else {
      // Unknown modes, including a mistaken "force" value, stay on the resume path.
      assert.equal(normalizeResumeMode(resumeMode), 'resume');
      assert.equal(plan.action, 'resume');
      assert.deepEqual(plan.ranges, savedRanges);
    }
    assert.equal(plan.preserveExisting, false);
  }
});

test('saved ranges still reject language or duration mismatches without discarding the checkpoint', () => {
  const savedRanges = makeRanges(10);
  const checkpoint = fillCheckpointChunks(
    createEmptyCheckpoint({
      videoId: 996,
      ...RESUME_CONTEXT,
      totalChunks: savedRanges.length,
      ranges: savedRanges,
    }),
    savedRanges,
    4
  );

  const languagePlan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: checkpoint,
    freshRanges: savedRanges,
    ...RESUME_CONTEXT,
    sourceLanguage: 'en',
  });
  assert.equal(languagePlan.action, 'preserve');
  assert.equal(languagePlan.preserveExisting, true);

  const durationPlan = resolveAsrCheckpointResume({
    resumeMode: 'resume',
    existingCheckpoint: checkpoint,
    freshRanges: savedRanges,
    ...RESUME_CONTEXT,
    audioDurationSec: 1200,
  });
  assert.equal(durationPlan.action, 'preserve');
});

test('audio subtitle worker persists checkpoint ranges and resolves resume through saved windows', () => {
  const workerSource = fs.readFileSync(new URL('../scripts/audio-subtitle-worker.js', import.meta.url), 'utf8');
  assert.match(workerSource, /resolveAsrCheckpointResume/);
  assert.match(workerSource, /createEmptyCheckpoint\(\{[\s\S]*ranges,/);
  assert.match(workerSource, /resumePlan\.preserveExisting/);
  assert.match(workerSource, /\{ \.\.\.resumePlan\.checkpoint, ranges, totalChunks \}/);
});
