const local = key => 'thaker-v2:' + key;
export function read(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(local(key))) ?? fallback; }
  catch { return fallback; }
}
export const write = (key, value) => localStorage.setItem(local(key), JSON.stringify(value));
let db;
function database() {
  return db ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('thaker-su-v2', 2);
    request.onupgradeneeded = () => {
      for (const name of ['files', 'pages']) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function operation(name, mode, handler) {
  const store = (await database()).transaction(name, mode);
  const request = handler(store.objectStore(name));
  return new Promise((resolve, reject) => {
    store.oncomplete = () => resolve(request.result);
    store.onerror = () => reject(store.error);
    store.onabort = () => reject(store.error);
  });
}
const maxSize = 15 * 1024 * 1024;
export async function cacheFile(file) {
  if (!file.size || file.size > maxSize) throw new Error('file_size');
  const bytes = await file.arrayBuffer();
  const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v => v.toString(16).padStart(2, '0')).join('');
  await operation('files', 'readwrite', store => store.put(file, id));
  return { id, name: file.name, type: file.type, size: file.size };
}
export async function restore(meta) {
  const file = await operation('files', 'readonly', store => store.get(meta.id));
  if (!file) throw new Error('file_missing');
  return file;
}

export const getStudyPage = key => operation('pages', 'readonly', store => store.get(key));

export async function saveStudyPage(key, data) {
  const record = { data };
  await operation('pages', 'readwrite', store => store.put(record, key));
  return record;
}
