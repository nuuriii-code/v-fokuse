'use strict';
// Автообновление распакованного расширения: проверяем update.json на GitHub Pages,
// скачиваем файлы новой версии, сверяем SHA-256 и записываем в папку расширения,
// которую пользователь один раз выбрал в попапе. После записи — перезагрузка расширения.
const UPDATE_ORIGIN = 'https://nuuriii-code.github.io/v-fokuse/extension/';
const UPDATE_DB_NAME = 'vfokuse-extension-updates';
const UPDATE_STORE = 'handles';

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

async function fetchUpdateInfo() {
  const response = await fetch(UPDATE_MANIFEST_URL + '?t=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw new Error('сервер обновлений ответил HTTP ' + response.status);
  let info;
  try { info = await response.json(); } catch { throw new Error('не удалось разобрать update.json'); }
  if (!info || typeof info.version !== 'string' || !info.files || typeof info.files !== 'object' || Array.isArray(info.files)) {
    throw new Error('некорректный формат update.json');
  }
  return info;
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

async function applyUpdate(handle, info) {
  const base = UPDATE_ORIGIN + UPDATE_VARIANT + '/';
  const entries = Object.entries(info.files);
  if (!entries.length) throw new Error('В манифесте обновления нет файлов.');
  const downloaded = [];
  for (const [relativePath, expectedValue] of entries) {
    if (!/^[A-Za-z0-9._\/-]+$/.test(relativePath) || relativePath.includes('..') || relativePath.startsWith('/')) {
      throw new Error('Недопустимый путь в обновлении: ' + relativePath);
    }
    const expected = typeof expectedValue === 'string' ? expectedValue : expectedValue && expectedValue.sha256;
    const url = base + relativePath + '?v=' + encodeURIComponent(info.version);
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('Не удалось скачать ' + relativePath + ': HTTP ' + response.status);
    const buffer = await response.arrayBuffer();
    if (expected) {
      const actual = await sha256Hex(buffer);
      if (actual !== String(expected).toLowerCase()) throw new Error('Файл ' + relativePath + ' не прошёл проверку SHA-256.');
    }
    downloaded.push([relativePath, new Uint8Array(buffer)]);
  }
  // manifest.json записываем последним: если загрузка оборвётся, версия не станет «наполовину новой».
  downloaded.sort((a, b) => Number(a[0] === 'manifest.json') - Number(b[0] === 'manifest.json'));
  for (const [relativePath, bytes] of downloaded) await writeFileToDirectory(handle, relativePath, bytes);
  return info.version;
}
