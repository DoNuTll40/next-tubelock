import test from 'node:test';
import assert from 'node:assert/strict';
import { pasteHashtags } from '../src/lib/tagPaste.mjs';

function paste(text, tags = []) {
  let prevented = false;
  let draft = 'draft';
  pasteHashtags({
    clipboardData: { getData: () => text },
    currentTarget: { value: draft, selectionStart: 5, selectionEnd: 5 },
    preventDefault: () => { prevented = true; },
  }, tags, next => { tags = next; }, value => { draft = value; });
  return { tags, prevented, draft };
}

test('paste Thai and English hashtags once, preserving spelling and order', () => {
  const sample = '#Highsstn #น้องฮาย #น้องไฮน์ #OnlyFansไทย #สาวหมวย #ThaiOnlyFans #SasatornBuain #DJ #ThaiCreator';
  assert.deepEqual(paste(sample + '\n#dj', ['Highsstn']), {
    tags: sample.split(' ').map(tag => tag.slice(1)), prevented: true, draft: 'draft',
  });
});

test('respect remaining slots and leave ordinary paste to the browser', () => {
  const existing = Array.from({ length: 14 }, (_, i) => String(i));
  assert.deepEqual(paste('#1, #new\n#extra', existing).tags, [...existing, 'new']);
  assert.equal(paste('multi word tag').prevented, false);
});
