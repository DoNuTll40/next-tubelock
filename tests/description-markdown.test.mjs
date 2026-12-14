import assert from 'node:assert/strict';
import test from 'node:test';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import {
  parseDescriptionMarkdown,
  serializeDescriptionMarkdown,
} from '../src/lib/descriptionMarkdown.mjs';

const manager = new MarkdownManager({
  extensions: [StarterKit.configure({ heading: { levels: [2, 3] } })],
});

const parse = (md) => parseDescriptionMarkdown(md, (chunk) => manager.parse(chunk));
const serialize = (doc) => serializeDescriptionMarkdown(doc, (nodeDoc) => manager.serialize(nodeDoc));

test('2 blank lines between blocks produce 1 empty paragraph and roundtrip identically', () => {
  const md = '> นับจากวันที่ก้าวเข้าสู่\n\n\n### ข้อมูลวิดีโอ\n\n- **รหัสเรื่อง:** STARS-178';
  const doc = parse(md);
  assert.deepEqual(
    doc.content.map((node) => node.type),
    ['blockquote', 'paragraph', 'heading', 'bulletList'],
  );
  assert.equal(doc.content[1].content, undefined);
  assert.equal(serialize(doc), md);
});

test('1 blank line stays a standard block separator with 0 empty paragraphs', () => {
  const md = '### Title\n\n*Subtitle*\n\n> Quote\n\n### Info';
  const doc = parse(md);
  assert.deepEqual(
    doc.content.map((node) => node.type),
    ['heading', 'paragraph', 'blockquote', 'heading'],
  );
  assert.equal(serialize(doc), md);
});

test('3 blank lines produce 2 empty paragraphs and roundtrip identically', () => {
  const md = 'บรรทัดแรก\n\n\n\nบรรทัดถัดไป';
  const doc = parse(md);
  assert.deepEqual(
    doc.content.map((node) => node.type),
    ['paragraph', 'paragraph', 'paragraph', 'paragraph'],
  );
  assert.equal(serialize(doc), md);
});

test('blank lines inside fenced code blocks are preserved verbatim and never split', () => {
  const md = '### Code\n\n```js\nconst a = 1;\n\n\n\nconst b = 2;\n```\n\n\n### After';
  const doc = parse(md);
  assert.deepEqual(
    doc.content.map((node) => node.type),
    ['heading', 'codeBlock', 'paragraph', 'heading'],
  );
  assert.equal(doc.content[1].content[0].text, 'const a = 1;\n\n\n\nconst b = 2;');
  assert.equal(serialize(doc), md);
});

test('leading and trailing blank lines roundtrip without creating phantom lines on single EOF newline', () => {
  const eofOnly = parse('hello\n');
  assert.equal(eofOnly.content.length, 1);

  const trailingOne = parse('hello\n\n');
  assert.deepEqual(trailingOne.content.map((n) => n.type), ['paragraph', 'paragraph']);
  assert.equal(serialize(trailingOne), 'hello\n\n');

  const leadingOne = parse('\n\nhello');
  assert.deepEqual(leadingOne.content.map((n) => n.type), ['paragraph', 'paragraph']);
  assert.equal(serialize(leadingOne), '\n\nhello');
});
