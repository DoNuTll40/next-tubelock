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
  const items = updateItems(readTemplates(storage, key), name, text);
  storage.setItem(key, JSON.stringify(items));
  return items;
}

function updateItems(current, name, text) {
  const items = current.filter(item => item.name !== name);
  if (text !== null) items.unshift({ name, text });
  return items;
}

// Only consult the legacy cache until the first successful IndexedDB write.
// An empty saved array must win over old entries after the last deletion.
export async function accessTemplates(key, change) {
  if (!globalThis.indexedDB) {
    return change ? writeTemplate(localStorage, key, change.name, change.text)
      : readTemplates(localStorage, key);
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('tubelock-description-templates', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('accounts');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('accounts', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('accounts');
      const request = store.get(key);
      let items;
      tx.oncomplete = () => resolve(items);
      tx.onabort = () => reject(tx.error);
      request.onsuccess = () => {
        try {
          items = request.result ?? readTemplates(localStorage, key);
          if (change) {
            items = updateItems(items, change.name, change.text);
            store.put(items, key);
          }
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}
