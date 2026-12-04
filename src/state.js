const local = key => 'thaker-v2:' + key;
export function read(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(local(key))) ?? fallback; }
  catch { return fallback; }
}
export const write = (key, value) => localStorage.setItem(local(key), JSON.stringify(value));
const configured = import.meta.env.VITE_API_URL || '';
export const getEndpoint = () => read('endpoint', configured);
export function setEndpoint(value) {
  const url = new URL(value || configured);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('invalid_endpoint');
  if (getEndpoint().replace(/\/$/, '') !== url.origin) clearSession();
  write('endpoint', url.origin);
}
export const signedIn = () => Number(sessionStorage.getItem(local('expires'))) > Date.now() && !!sessionStorage.getItem(local('token'));
export function clearSession() {
  sessionStorage.removeItem(local('token'));
  sessionStorage.removeItem(local('expires'));
}
export async function api(path, options = {}) {
  const { method = 'GET', body, raw = false } = options;
  const endpoint = getEndpoint();
  if (!endpoint) throw new Error('invalid_endpoint');
  const token = signedIn() && sessionStorage.getItem(local('token'));
  const binary = body instanceof Blob;
  const response = await fetch(endpoint.replace(/\/$/, '') + '/api/' + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined || binary ? body : JSON.stringify(body),
    cache: 'no-store'
  });
  if (response.ok) return raw ? response.blob() : response.json();
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== 'login') clearSession();
  throw Object.assign(new Error(data.error || 'server_error'), {
    status: response.status, retry: response.headers.get('Retry-After')
  });
}
export async function signIn(password) {
  const result = await api('login', { method: 'POST', body: { password } });
  sessionStorage.setItem(local('token'), result.token);
  sessionStorage.setItem(local('expires'), result.expires);
}

export const remote = key => api('records/' + key);
export const put = (key, body) => api('records/' + key, { method: 'PUT', body });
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
const chunkSize = 512 * 1024;
const maxSize = 15 * 1024 * 1024;
export async function cacheFile(file) {
  if (!file.size || file.size > maxSize) throw new Error('file_size');
  const bytes = await file.arrayBuffer();
  const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v => v.toString(16).padStart(2, '0')).join('');
  await operation('files', 'readwrite', store => store.put(file, id));
  return { id, name: file.name, type: file.type, size: file.size };
}
export async function upload(meta) {
  if (read('uploaded-' + meta.id) === getEndpoint()) return;
  const file = await operation('files', 'readonly', store => store.get(meta.id));
  if (!file) return;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    await api('files/' + meta.id + '/' + offset / chunkSize, { method: 'PUT', body: file.slice(offset, offset + chunkSize) });
  }
  write('uploaded-' + meta.id, getEndpoint());
}
export async function restore(meta) {
  const cached = await operation('files', 'readonly', store => store.get(meta.id));
  if (cached) return cached;
  const parts = [];
  for (let offset = 0; offset < meta.size; offset += chunkSize) {
    parts.push(await api('files/' + meta.id + '/' + offset / chunkSize, { raw: true }));
  }
  const file = new File(parts, meta.name, { type: meta.type });
  if (file.size !== meta.size || (await cacheFile(file)).id !== meta.id) throw new Error('file_integrity');
  return file;
}

export async function getStudyPage(key) {
  const local = await operation('pages', 'readonly', store => store.get(key));
  if (local) return local;
  if (!signedIn()) return null;
  const result = await remote(key);
  if (!result) return null;
  const record = { data: result, synced: getEndpoint() };
  await operation('pages', 'readwrite', store => store.put(record, key));
  return record;
}

export async function saveStudyPage(key, data, synced = '') {
  const record = { data, synced };
  await operation('pages', 'readwrite', store => store.put(record, key));
  return record;
}
