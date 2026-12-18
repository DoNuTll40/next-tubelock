import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';

const source = readFileSync(new URL('../src/app/api/upload/complete/route.js', import.meta.url), 'utf8');
const vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nสวัสดี';
const srt = '1\n00:00:00,000 --> 00:00:02,000\nสวัสดี';

async function complete(payload, { isNone = false } = {}) {
  const workflows = [];
  const workflowInputs = [];
  const fields = {};
  const sql = async (parts, ...params) => {
    if (parts[0].includes('SELECT id, title')) {
      return [{ id: 980, status: 'UPLOADING', source_language: isNone ? 'none' : 'th', raw_file_name: 'original.webm' }];
    }
    parts.forEach((part, index) => {
      const column = part.match(/(subtitle_status|subtitle_srt|subtitle_vtt) = CASE WHEN $/)?.[1];
      if (column) fields[column] = { condition: params[index], value: params[index + 1] };
    });
    return [{ id: 980 }];
  };
  const deps = {
    getDb: () => sql, getCachedServerSession: async () => ({ id: 1 }), isAdmin: () => false,
    NextResponse: Response, validateSavedDescription: text => text, getRawUploadMismatch: async () => null,
    normalizeVideoLanguageCode: code => code, getVideoLanguage: () => ({ isNone, label: isNone ? 'ไม่มีเสียงพูด' : 'ไทย' }),
    normalizeVideoVisibility: value => value, CONTENT_RATINGS: [{ id: 'all' }], EVALUATED_RATING_STATUSES: [],
    isWorkflowConfigured: () => true, appendWorkerLog: async () => {}, isSubtitleWorkflowActive: () => false,
    randomUUID: () => 'test',
    triggerGitHubWorkflow: async (name, inputs) => {
      workflows.push(name);
      workflowInputs.push({ name, inputs });
    },
    apiError: error => { throw error; },
  };
  const POST = compileFunction('return async function POST' + source.split('export async function POST')[1],
    Object.keys(deps))(...Object.values(deps));
  const response = await POST(new Request('https://fixture.invalid/api/upload/complete', {
    method: 'POST', body: JSON.stringify({ videoId: 980, runAiRatingVerify: false, ...payload }),
  }));
  return { status: response.status, fields, workflows, workflowInputs };
}

for (const [format, text] of [['Vtt', vtt], ['Srt', srt]]) {
  test(`manual ${format} binds booleans for all three SQL conditions, preserves text, and dispatches audio-only extraction`, async () => {
    const { status, fields, workflows, workflowInputs } = await complete({ subtitleMode: 'manual', ['manualSubtitle' + format]: text });
    assert.equal(status, 200);
    assert.deepEqual(Object.values(fields).map(field => field.condition), [true, true, true]);
    assert.equal(fields.subtitle_vtt.value, format === 'Vtt' ? text : '');
    assert.equal(fields.subtitle_srt.value, format === 'Srt' ? text : '');
    assert.deepEqual(workflows, ['extract-audio-subtitles.yml', 'transcode.yml']);
    assert.match(workflowInputs[0].inputs.job_id, /-audio$/);
  });
}

test('source language none dispatches audio-only extraction without AI transcription', async () => {
  const { status, fields, workflows, workflowInputs } = await complete({ subtitleMode: 'auto', sourceLanguage: 'none' }, { isNone: true });
  assert.equal(status, 200);
  assert.deepEqual(Object.values(fields).map(field => field.condition), [false, false, false]);
  assert.deepEqual(workflows, ['extract-audio-subtitles.yml', 'transcode.yml']);
  assert.match(workflowInputs[0].inputs.job_id, /-audio$/);
});

test('unreadable manual subtitles do not silently trigger transcription or publish', async () => {
  const result = await complete({ subtitleMode: 'manual', manualSubtitleVtt: '  ' });
  assert.equal(result.status, 400);
  assert.deepEqual(result.fields, {});
  assert.deepEqual(result.workflows, []);
});

test('automatic subtitles still dispatch audio and transcode jobs', async () => {
  const { status, fields, workflows, workflowInputs } = await complete({ subtitleMode: 'auto' });
  assert.equal(status, 200);
  assert.deepEqual(Object.values(fields).map(field => field.condition), [false, false, false]);
  assert.deepEqual(workflows, ['extract-audio-subtitles.yml', 'transcode.yml']);
  assert.match(workflowInputs[0].inputs.job_id, /-auto$/);
});
