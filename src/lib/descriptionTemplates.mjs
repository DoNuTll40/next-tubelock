export function templateText(markdown) {
  return markdown.replace(/^[ \t]*:::(?:album|image) [\w-]+[ \t]*\r?\n?/gm, '').trimEnd();
}

export function readTemplates(storage, key) {
  const items = JSON.parse(storage.getItem(key) ?? '[]');
  if (!Array.isArray(items) || !items.every(item =>
    typeof item?.name === 'string' && typeof item.text === 'string')) {
    throw new Error('Invalid description templates');
  }
  return items;
}

export function writeTemplate(storage, key, name, text) {
  const items = readTemplates(storage, key).filter(item => item.name !== name);
  if (text !== null) items.unshift({ name, text });
  storage.setItem(key, JSON.stringify(items));
  return items;
}
