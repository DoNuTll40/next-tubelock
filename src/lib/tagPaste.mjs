export function pasteHashtags(event, tags, setTags, setInput) {
  const text = event.clipboardData.getData('text/plain').trim();
  if (!text.startsWith('#')) return;

  const matches = text.match(/#[^#\s,]+/gu);
  if (!matches) return;
  event.preventDefault();

  const next = [...tags];
  const seen = new Set(tags.map(tag => tag.toLowerCase()));
  for (const match of matches) {
    if (next.length >= 15) break;
    const tag = match.slice(1);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(tag);
  }
  if (next.length !== tags.length) setTags(next);

  // Keep any unselected draft text when the paste creates chips.
  const { value, selectionStart, selectionEnd } = event.currentTarget;
  setInput(value.slice(0, selectionStart) + value.slice(selectionEnd));
}
