import test from 'node:test';
import assert from 'node:assert/strict';
import { templateText, readTemplates, writeTemplate } from '../src/lib/descriptionTemplates.mjs';

test('keep Thai Markdown and omit references to video-specific media', () => {
  assert.equal(templateText('## ชื่อ\n\n:::image photo-1\n**รายละเอียด**\n:::album album_2'), '## ชื่อ\n\n**รายละเอียด**');
  assert.equal(templateText(':::image a\n:::album b'), '');
});

test('templates survive reload, update by name and stay separate per account', () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) };
  writeTemplate(storage, 'account1', 'intro', '# Hello');
  writeTemplate(storage, 'account1', 'footer', 'ท้ายคลิป');
  writeTemplate(storage, 'account1', 'intro', '## สวัสดี');
  assert.deepEqual(readTemplates(storage, 'account2'), []);
  assert.deepEqual(readTemplates(storage, 'account1'), [
    { name: 'intro', text: '## สวัสดี' }, { name: 'footer', text: 'ท้ายคลิป' },
  ]);
  writeTemplate(storage, 'account1', 'intro', null);
  assert.deepEqual(readTemplates(storage, 'account1'), [{ name: 'footer', text: 'ท้ายคลิป' }]);
  data.set('account1', 'invalid');
  assert.throws(() => writeTemplate(storage, 'account1', 'intro', 'new'));
  assert.equal(data.get('account1'), 'invalid');
});
