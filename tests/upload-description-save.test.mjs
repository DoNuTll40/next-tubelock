import test from 'node:test';
import assert from 'node:assert/strict';
import { compileFunction } from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/upload/page.jsx', import.meta.url), 'utf8');
const handler = source.match(/  async function saveDescription\([^]*?\n  \}/)[0];

function editor(id, fetch) {
  const deps = {
    activeVideoIdRef: { current: id }, descriptionRef: { current: 'before' },
    descriptionDocumentText: String, DESCRIPTION_TEXT_LIMIT: 5000,
    serializeDescriptionDocument: v => v.document,
    fetch, addLog() {}, setDescription() {},
    localStorage: { setItem() { throw new Error('QuotaExceededError'); } },
  };
  const save = compileFunction(handler + '\nreturn saveDescription;', Object.keys(deps))(...Object.values(deps));
  return { save: text => save({ document: text, albums: [] }), ref: deps.descriptionRef };
}

test('two upload tabs save independent descriptions even when shared storage is full', async () => {
  const saved = {};
  const patch = async (path, options) => {
    assert.equal(options.method, 'PATCH');
    saved[path] = JSON.parse(options.body).description;
    return Response.json({ success: true });
  };
  await Promise.all([editor(1, patch).save('one'), editor(2, patch).save('two')]);
  assert.deepEqual(saved, { '/api/videos/1': 'one', '/api/videos/2': 'two' });
});

test('a failed PATCH keeps the editor open for retry, including during upload', async () => {
  const tab = editor(2, async () => Response.json({ error: 'failed' }, { status: 503 }));
  await assert.rejects(tab.save('two'), /failed/);
  assert.equal(tab.ref.current, 'before');
  await assert.rejects(editor(null, null).save('two'));
});
