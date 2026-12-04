import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { compileFunction } from 'node:vm';

const source = await fs.readFile(new URL('../src/app/api/videos/queue/route.js', import.meta.url), 'utf8');
const body = source
  .replace(/^import\s+[\s\S]+?\sfrom\s+['"][^'"]+['"];\s*/gm, '')
  .replace(/^export /gm, '');

function loadHandler({ userId = null, rows = [] } = {}) {
  const queries = [];
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ query, values });
    return rows;
  };
  const dependencies = {
    apiError: () => Response.json({ success: false, queue: [] }, { status: 500 }),
    getSessionUserId: async () => userId,
    isAdmin: id => id === 1,
    accessError: status => Response.json({ success: false }, { status }),
    NextResponse: { json: (body, options) => Response.json(body, options) },
    getDb: () => sql,
  };
  const GET = compileFunction(`${body}\nreturn GET;`, Object.keys(dependencies))(...Object.values(dependencies));
  return { GET, queries };
}

const summaryRequest = () => new Request('https://fixture.invalid/api/videos/queue?summary=1');

test('upload progress summary requires authentication before reading the queue', async () => {
  const { GET, queries } = loadHandler();
  const result = await GET(summaryRequest());
  assert.equal(result.status, 401);
  assert.deepEqual(queries, []);
});

test('owner and admin summaries return only the card ID, state and progress from one scoped read', async () => {
  const rows = [
    { id: 9, status: 'READY', transcode_progress: 77, stage_detail: 'private stage', raw_file_name: 'private source.mp4' },
    { id: 11, status: 'QUEUED', transcode_progress: 0, error_message: 'internal worker error', version_id: 3 },
  ];
  for (const userId of [7, 1]) {
    const { GET, queries } = loadHandler({ userId, rows });
    const result = await GET(summaryRequest());
    assert.equal(result.status, 200);
    assert.match(result.headers.get('cache-control') ?? '', /\bno-store\b/);
    assert.deepEqual(await result.json(), {
      success: true,
      queue: [
        { id: 9, status: 'READY', transcodeProgress: 77 },
        { id: 11, status: 'QUEUED', transcodeProgress: 0 },
      ],
    });

    assert.equal(queries.length, 1);
    const [{ query, values }] = queries;
    assert.match(query, /^(SELECT|WITH)\b/i);
    assert.doesNotMatch(query, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i);
    const accessChecks = [...query.matchAll(/\(\? OR (?:\w+\.)?user_id\s*=\s*\?\)/gi)];
    assert.ok(accessChecks.length > 0);
    for (const { index } of accessChecks) {
      const offset = query.slice(0, index).split('?').length - 1;
      assert.deepEqual(values.slice(offset, offset + 2), [userId === 1, userId]);
    }
  }
});

test('the summary selects current work per card, preferring the video over its latest updated version', async () => {
  const { GET, queries } = loadHandler({ userId: 7 });
  const result = await GET(summaryRequest());
  assert.equal(result.status, 200);
  assert.equal(queries.length, 1);
  const [{ query }] = queries;
  assert.match(query, /\bFROM videos\b/i);
  assert.match(query, /\b(?:FROM|JOIN) video_versions\b/i);
  assert.match(query, /status IN \('UPLOADING', 'QUEUED', 'PROCESSING', 'TRANSCODING'\)/i);
  const readyPredicate = /status\s*=\s*'READY'\s+AND\s+(?:(?:\w+\.)?transcode_progress\s+BETWEEN\s+1\s+AND\s+99|(?:\w+\.)?transcode_progress\s*>\s*0\s+AND\s+(?:\w+\.)?transcode_progress\s*<\s*100)/i;
  assert.match(query, readyPredicate);
  assert.match(query, /SELECT DISTINCT ON \(id\)/i);
  assert.match(query, /v\.status::text\b/i);
  assert.match(query, /vv\.status::text\b/i);
  assert.match(query, /FALSE AS is_version FROM videos\b/i);
  assert.match(query, /TRUE AS is_version FROM video_versions\b/i);
  assert.match(query, /ORDER BY id, is_version(?: ASC)?, updated_at DESC NULLS LAST/i);
});
