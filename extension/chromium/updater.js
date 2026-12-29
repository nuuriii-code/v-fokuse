'use strict';
// Автообновление распакованного расширения: проверяем подписанный update.json на GitHub Pages,
// скачиваем файлы новой версии, сверяем SHA-256 каждого файла и записываем в папку расширения,
// которую пользователь один раз выбрал в попапе. После записи — перезагрузка расширения.
// Подпись ленты (ECDSA P-256) проверяется публичным ключом, зашитым ниже: без приватного ключа
// из офлайн-бэкапа подменить update.json и файлы нельзя даже при компрометации GitHub-аккаунта.
const UPDATE_ORIGIN = 'https://nuuriii-code.github.io/v-fokuse/extension/';
const UPDATE_PUBLIC_KEY = 'BOCTUzoHSxTN6C7kieglNgPg7idrn4Li6zw79zKrPvkrYy3CNujHgpVWLqpXUTVf+8R12hPcZjlq47ALVJLUmkE=';
const UPDATE_DB_NAME = 'vfokuse-extension-updates';
const UPDATE_STORE = 'handles';
const UPDATE_MANIFEST_MAX_BYTES = 256 * 1024;
const UPDATE_MAX_FILES = 64;
const UPDATE_MAX_FILE_BYTES = 2 * 1024 * 1024;
const UPDATE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

function updateExtensionApi() {
  return globalThis.browser || globalThis.chrome;
}

function updateVariant() {
  const ext = updateExtensionApi();
  let manifest = {};
  try { manifest = ext && ext.runtime && ext.runtime.getManifest ? ext.runtime.getManifest() : {}; } catch {}
  return manifest.browser_specific_settings ? 'firefox' : 'chromium';
}

const UPDATE_VARIANT = updateVariant();
const UPDATE_MANIFEST_URL = UPDATE_ORIGIN + UPDATE_VARIANT + '/update.json';

function currentExtensionVersion() {
  const ext = updateExtensionApi();
  try { return String(ext.runtime.getManifest().version || '0'); } catch { return '0'; }
}

function compareVersions(a, b) {
  const left = String(a || '').split(/[.\-+]/).map(part => parseInt(part, 10) || 0);
  const right = String(b || '').split(/[.\-+]/).map(part => parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function updateBytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function updateBase64ToBytes(value) {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function updateBase64Url(bytes) {
  return updateBytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function updateCanonicalPayload(version, files) {
  const lines = Object.keys(files).sort().map(path => path + ':' + files[path]);
  return 'vfokuse-extension-update-v1\n' + version + '\n' + lines.join('\n');
}

let updatePublicKeyPromise = null;
function updatePublicKey() {
  if (!updatePublicKeyPromise) {
    updatePublicKeyPromise = crypto.subtle.importKey(
      'raw', updateBase64ToBytes(UPDATE_PUBLIC_KEY),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    ).catch(error => {
      updatePublicKeyPromise = null;
      throw error;
    });
  }
  return updatePublicKeyPromise;
}

function validUpdatePath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.length > 160) return false;
  if (!/^[A-Za-z0-9._\/-]+$/.test(relativePath) || relativePath.includes('..') || relativePath.startsWith('/')) return false;
  return relativePath.split('/').every(part => part && part !== '.' && part !== '..');
}

async function validateUpdateInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('некорректный формат update.json');
  if (typeof info.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(info.version)) {
    throw new Error('некорректная версия в update.json');
  }
  if (!info.files || typeof info.files !== 'object' || Array.isArray(info.files)) {
    throw new Error('некорректный список файлов в update.json');
  }
  const names = Object.keys(info.files);
  if (!names.length || names.length > UPDATE_MAX_FILES) throw new Error('некорректное число файлов в update.json');
  const files = {};
  for (const path of names) {
    if (!validUpdatePath(path)) throw new Error('Недопустимый путь в обновлении: ' + path);
    const hash = info.files[path];
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error('В обновлении нет корректного SHA-256 для файла ' + path);
    }
    files[path] = hash;
  }
  if (!Object.prototype.hasOwnProperty.call(files, 'manifest.json')) throw new Error('В обновлении нет manifest.json');
  if (info.zip !== undefined && (typeof info.zip !== 'string' || !/^https:\/\//.test(info.zip) || info.zip.length > 600)) {
    throw new Error('некорректная ссылка на архив в update.json');
  }
  if (typeof info.signature !== 'string' || info.signature.length > 200) throw new Error('В update.json нет подписи.');
  let signature;
  try { signature = updateBase64ToBytes(info.signature); } catch { throw new Error('Подпись update.json повреждена.'); }
  if (signature.length !== 64) throw new Error('Подпись update.json повреждена.');
  const key = await updatePublicKey();
  const payload = new TextEncoder().encode(updateCanonicalPayload(info.version, files));
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, payload);
  if (!valid) throw new Error('Подпись update.json не совпала: обновление отклонено.');
  return { version: info.version, zip: info.zip || '', files, signature: info.signature };
}

async function readResponseLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('файл обновления слишком большой');
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error('файл обновления слишком большой');
        }
        chunks.push(value);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) throw new Error('файл обновления слишком большой');
  return new Uint8Array(buffer);
}

async function fetchUpdateInfo() {
  const response = await fetch(UPDATE_MANIFEST_URL + '?t=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw new Error('сервер обновлений ответил HTTP ' + response.status);
  const bytes = await readResponseLimited(response, UPDATE_MANIFEST_MAX_BYTES);
  let info;
  try { info = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('не удалось разобрать update.json'); }
  return await validateUpdateInfo(info);
}

async function checkForUpdate() {
  const info = await fetchUpdateInfo();
  return compareVersions(info.version, currentExtensionVersion()) > 0 ? info : null;
}

function openUpdateDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(UPDATE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(UPDATE_STORE)) db.createObjectStore(UPDATE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('не удалось открыть базу обновлений'));
  });
}

async function updateStoreRequest(mode, action) {
  const db = await openUpdateDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(UPDATE_STORE, mode);
      const request = action(tx.objectStore(UPDATE_STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error || new Error('ошибка базы обновлений'));
      tx.onabort = () => reject(tx.error || new Error('ошибка базы обновлений'));
    });
  } finally {
    db.close();
  }
}

async function saveDirHandle(handle) {
  await updateStoreRequest('readwrite', store => store.put(handle, 'dir'));
}

async function loadDirHandle() {
  try { return (await updateStoreRequest('readonly', store => store.get('dir'))) || null; } catch { return null; }
}

async function clearDirHandle() {
  try { await updateStoreRequest('readwrite', store => store.delete('dir')); } catch {}
}

async function validateExtensionFolder(handle) {
  let manifest;
  try {
    const fileHandle = await handle.getFileHandle('manifest.json');
    manifest = JSON.parse(await (await fileHandle.getFile()).text());
  } catch {
    throw new Error('В выбранной папке нет manifest.json расширения «В фокусе».');
  }
  if (manifest.manifest_version !== 3 || !/В фокусе/i.test(String(manifest.name || ''))) {
    throw new Error('Выбери папку chromium (или firefox) с распакованным расширением «В фокусе» — там, где лежит manifest.json.');
  }
  await handle.getFileHandle('popup.html');
  return manifest;
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function writeFileToDirectory(root, relativePath, bytes) {
  const parts = relativePath.split('/');
  const name = parts.pop();
  let directory = root;
  for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: true });
  const fileHandle = await directory.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch {}
    throw error;
  }
}

async function applyUpdate(handle, rawInfo) {
  const info = await validateUpdateInfo(rawInfo);
  const base = UPDATE_ORIGIN + UPDATE_VARIANT + '/';
  const entries = Object.entries(info.files);
  let totalBytes = 0;
  const downloaded = [];
  for (const [relativePath, expectedHash] of entries) {
    const url = base + relativePath + '?v=' + encodeURIComponent(info.version);
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('Не удалось скачать ' + relativePath + ': HTTP ' + response.status);
    const bytes = await readResponseLimited(response, UPDATE_MAX_FILE_BYTES);
    totalBytes += bytes.length;
    if (totalBytes > UPDATE_MAX_TOTAL_BYTES) throw new Error('Обновление слишком большое.');
    const actual = await sha256Hex(bytes);
    if (actual !== expectedHash) throw new Error('Файл ' + relativePath + ' не прошёл проверку SHA-256.');
    if (relativePath === 'manifest.json') {
      let manifest;
      try { manifest = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('Новый manifest.json повреждён.'); }
      if (manifest.manifest_version !== 3 || manifest.version !== info.version || !/В фокусе/i.test(String(manifest.name || ''))) {
        throw new Error('Новый manifest.json не соответствует версии обновления.');
      }
    }
    downloaded.push([relativePath, bytes]);
  }
  // manifest.json записываем последним: если загрузка оборвётся, версия не станет «наполовину новой».
  downloaded.sort((a, b) => Number(a[0] === 'manifest.json') - Number(b[0] === 'manifest.json'));
  for (const [relativePath, bytes] of downloaded) await writeFileToDirectory(handle, relativePath, bytes);
  return info.version;
}
