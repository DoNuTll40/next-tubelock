const controls = 'input, textarea, select, [role="textbox"], [role="slider"], [role="listbox"], [role="option"], [contenteditable="true"], [contenteditable=""]';

// Physical key codes keep shortcuts in the same places with a Thai keyboard.
// KeyboardEvent.key is the fallback for keyboards without a physical key code.
export function subtitleShortcut(event, keyboardFocus = true) {
  const { target, code, key, shiftKey, repeat } = event;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.ctrlKey || event.metaKey || event.altKey || key === 'Process' || key === 'Dead') return null;
  if (target?.isContentEditable || target?.closest?.(controls)) return null;

  if (key === '?' || (code === 'Slash' && shiftKey)) return repeat ? null : 'help';
  const physical = code && code !== 'Unidentified' ? code : key;
  switch (physical) {
    case 'ArrowLeft': return shiftKey ? 'backSecond' : 'back';
    case 'ArrowRight': return shiftKey ? 'forwardSecond' : 'forward';
    case 'ArrowUp': return 'previous';
    case 'ArrowDown': return 'next';
    case 'PageUp': return 'panLeft';
    case 'PageDown': return 'panRight';
    case 'Equal': case 'NumpadAdd': case '+': case '=': return 'zoomIn';
    case 'Minus': case 'NumpadSubtract': case '-': return 'zoomOut';
  }

  if (repeat) return null;
  switch (physical) {
    case 'Space': case ' ':
      // After Tab, Space must still activate the focused button. A mouse
      // click should leave Space available to play the selected cue.
      return keyboardFocus && target?.closest?.('button, [role="button"]') ? null : 'play';
    case 'KeyK': case 'k': case 'K': return 'play';
    case 'KeyM': case 'm': case 'M': return 'mute';
    case 'KeyF': case 'f': case 'F': return 'fit';
    case 'KeyL': case 'l': case 'L': return 'loop';
    case 'Home': return 'start';
    case 'End': return 'end';
    case 'Delete': case 'Backspace': return 'delete';
    default: return null;
  }
}
