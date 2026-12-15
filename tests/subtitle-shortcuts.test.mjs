import assert from 'node:assert/strict';
import test from 'node:test';
import { subtitleShortcut } from '../src/lib/subtitleShortcuts.mjs';

test('editor navigation, pan and zoom permit key repeat', () => {
  for (const [code, action] of Object.entries({
    ArrowLeft: 'back', ArrowRight: 'forward', ArrowUp: 'previous', ArrowDown: 'next',
    PageUp: 'panLeft', PageDown: 'panRight', Equal: 'zoomIn', Minus: 'zoomOut',
    NumpadAdd: 'zoomIn', NumpadSubtract: 'zoomOut',
  })) {
    assert.equal(subtitleShortcut({ code }), action);
    assert.equal(subtitleShortcut({ code, repeat: true }), action);
  }
  assert.equal(subtitleShortcut({ code: 'ArrowLeft', shiftKey: true }), 'backSecond');
  assert.equal(subtitleShortcut({ code: 'ArrowRight', shiftKey: true, repeat: true }), 'forwardSecond');
});

test('one-shot actions work with a Thai keyboard layout or missing physical codes', () => {
  for (const [code, key, action] of [
    ['KeyK', 'า', 'play'], ['KeyL', 'ส', 'loop'], ['KeyF', 'ด', 'fit'],
    ['KeyM', 'ท', 'mute'], ['Space', ' ', 'play'], ['Home', 'Home', 'start'],
    ['End', 'End', 'end'], ['Delete', 'Delete', 'delete'], ['Backspace', 'Backspace', 'delete'], ['Slash', 'ฦ', 'help'],
  ]) {
    const event = { code, key, shiftKey: code === 'Slash' };
    assert.equal(subtitleShortcut(event), action);
    assert.equal(subtitleShortcut({ ...event, repeat: true }), null);
  }
  assert.equal(subtitleShortcut({ key: '?' }), 'help');
  assert.equal(subtitleShortcut({ key: 'k', code: 'Unidentified' }), 'play');
  assert.equal(subtitleShortcut({ key: '+' }), 'zoomIn');
  assert.equal(subtitleShortcut({ key: 'Tab' }), null);
  assert.equal(subtitleShortcut({ code: 'Slash' }), null);
});

test('native input, trim handles, composition and system shortcuts take precedence', () => {
  for (const field of ['input', 'textarea', 'select', '[role="textbox"]', '[role="slider"]', '[role="listbox"]', '[role="option"]']) {
    const target = { closest: selector => selector.split(', ').includes(field) };
    assert.equal(subtitleShortcut({ code: 'ArrowLeft', target }, false), null);
    assert.equal(subtitleShortcut({ code: 'Space', target }), null);
  }
  for (const override of [
    { defaultPrevented: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'Process' }, { key: 'Dead' },
    { target: { isContentEditable: true } },
  ]) {
    assert.equal(subtitleShortcut({ code: 'KeyK', ...override }), null);
  }
});

test('Space preserves button activation after Tab and plays after a pointer click', () => {
  const target = { closest: selector => selector.includes('button') };
  assert.equal(subtitleShortcut({ code: 'Space', target }), null);
  assert.equal(subtitleShortcut({ code: 'Space', target }, false), 'play');
  assert.equal(subtitleShortcut({ code: 'KeyK', target }), 'play');
});
