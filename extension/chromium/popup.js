'use strict';
const ext = globalThis.browser || globalThis.chrome;
const $ = id => document.getElementById(id);
let article = null;
let readerUrl = DEFAULT_READER_URL;
let useSelection = false;
let busy = false;

function activeText() {
  if (!article) return '';
  return useSelection && article.selection ? article.selection : article.text;
}

function setMessage(text) {
  $('message').textContent = text || '';
}

function updatePreview() {
  if (!article) return;
  const text = activeText();
  const words = countWords(text);
  $('stats').textContent = `Слов: ${words.toLocaleString('ru')} · знаков: ${text.length.toLocaleString('ru')}`;
  const flat = text.replace(/\s+/g, ' ').trim();
  $('preview').textContent = flat.length > 240 ? flat.slice(0, 240).trimEnd() + '…' : flat;
}

async function init() {
  try {
    const stored = await ext.storage.local.get({ readerUrl: DEFAULT_READER_URL });
    readerUrl = normalizeReaderUrl(stored.readerUrl) || DEFAULT_READER_URL;
  } catch {
    readerUrl = DEFAULT_READER_URL;
  }
  $('readerUrl').value = readerUrl;

  try {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('Нет активной вкладки.');
    if (tab.url && !/^(https?|file):/i.test(tab.url)) {
      throw new Error('Открой статью на сайте (http/https), затем нажми на значок «В фокусе».');
    }
    const results = await ext.scripting.executeScript({ target: { tabId: tab.id }, func: extractArticle });
    const result = results && results[0] && results[0].result;
    if (!result || !result.text || countWords(result.text) < 3) {
      throw new Error('На этой странице не нашлось текста статьи.');
    }
    article = result;
    $('title').value = article.title || 'Статья';
    if (article.selection && countWords(article.selection) >= 12) {
      $('selWrap').hidden = false;
      $('selWords').textContent = countWords(article.selection).toLocaleString('ru');
    }
    $('status').hidden = true;
    $('result').hidden = false;
    $('open').disabled = false;
    updatePreview();
    $('open').focus();
  } catch (error) {
    const raw = String((error && error.message) || error || '');
    const denied = /cannot access|permission|missing host|not allowed/i.test(raw);
    $('status').classList.add('error');
    $('status').textContent = denied
      ? 'Нет доступа к этой странице. Открой обычный сайт (http/https); для локальных файлов разреши расширению доступ к file:// в его настройках.'
      : raw || 'Не удалось прочитать страницу.';
  }
}

$('selOnly').onchange = () => {
  useSelection = $('selOnly').checked;
  updatePreview();
  setMessage('');
};
$('title').oninput = () => setMessage('');

$('open').onclick = async () => {
  if (busy || !article) return;
  busy = true;
  $('open').disabled = true;
  setMessage('');
  try {
    const title = $('title').value.trim() || article.title || 'Статья';
    const url = await buildArticleUrl(readerUrl, { title, text: activeText(), url: article.url });
    await ext.tabs.create({ url });
    window.close();
  } catch (error) {
    setMessage((error && error.message) || 'Не удалось открыть читалку.');
    $('open').disabled = false;
  } finally {
    busy = false;
  }
};

$('saveUrl').onclick = async () => {
  const normalized = normalizeReaderUrl($('readerUrl').value);
  if (!normalized) {
    $('urlMessage').textContent = 'Нужен адрес вида https://… (или file:///…/index.html).';
    return;
  }
  readerUrl = normalized;
  $('readerUrl').value = normalized;
  try {
    await ext.storage.local.set({ readerUrl });
    $('urlMessage').textContent = 'Адрес сохранён.';
  } catch {
    $('urlMessage').textContent = 'Не удалось сохранить настройку.';
  }
};
$('readerUrl').onkeydown = event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('saveUrl').click();
  }
};

let updateBusy = false;
let updateStatus = {};

function setUpdateStatus(text, isError) {
  const element = $('updateStatus');
  element.textContent = text;
  element.classList.toggle('error', Boolean(isError));
}

function showUpdateBanner(text) {
  $('updateBannerText').textContent = text || '';
  $('updateBanner').hidden = !text;
}

async function updateHandleState() {
  const handle = await loadDirHandle();
  if (!handle) return { handle: null, permission: 'none' };
  let permission = 'prompt';
  try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch {}
  return { handle, permission };
}

async function refreshUpdateUi(statusFromServer) {
  let status = statusFromServer;
  if (!status) {
    try { status = await ext.runtime.sendMessage({ type: 'vfokuse-update-status' }); } catch { status = {}; }
  }
  updateStatus = status || {};
  const current = ext.runtime.getManifest().version;
  const canPick = typeof showDirectoryPicker === 'function';
  const { handle, permission } = await updateHandleState();
  const available = Boolean(updateStatus.available && updateStatus.latest);
  const latest = updateStatus.latest || current;
  const error = updateStatus.error || '';
  const connectButton = $('connectFolder');
  const applyButton = $('applyUpdate');
  const actions = $('updateActions');
  const bannerButton = $('updateBannerBtn');

  $('extVersion').textContent = current;
  connectButton.hidden = true;
  applyButton.hidden = true;
  applyButton.textContent = 'Обновить сейчас';
  actions.hidden = false;
  $('updateHint').textContent = '';

  if (error) {
    setUpdateStatus('Не удалось проверить обновления: ' + error, true);
    showUpdateBanner('');
    actions.hidden = true;
    return;
  }
  if (available) {
    showUpdateBanner('Доступна версия ' + latest);
    if (canPick) {
      if (!handle) {
        setUpdateStatus('Доступна версия ' + latest + '. Подключи папку расширения — и обновления будут ставиться сами.');
        connectButton.hidden = false;
        bannerButton.textContent = 'Подключить';
      } else if (permission === 'granted') {
        setUpdateStatus('Доступна версия ' + latest + '. Обновляю…');
        applyButton.hidden = false;
        bannerButton.textContent = 'Обновить';
      } else {
        setUpdateStatus('Доступна версия ' + latest + '. Нажми «Обновить», чтобы разрешить запись в папку.');
        applyButton.hidden = false;
        bannerButton.textContent = 'Обновить';
      }
    } else {
      setUpdateStatus('Доступна версия ' + latest + '. В этом браузере новую версию нужно скачать вручную.');
      bannerButton.textContent = 'Скачать';
    }
    return;
  }
  showUpdateBanner('');
  if (canPick) {
    if (handle && permission === 'granted') {
      setUpdateStatus('Установлена последняя версия ' + current + '. Автообновление включено.');
      $('updateHint').textContent = 'Папка расширения подключена — новые версии будут ставиться сами.';
      actions.hidden = true;
    } else if (handle) {
      setUpdateStatus('Папка подключена, но браузер просит подтвердить доступ к ней.');
      applyButton.textContent = 'Разрешить доступ';
      applyButton.hidden = false;
    } else {
      setUpdateStatus('Установлена версия ' + current + '. Чтобы обновления ставились сами, один раз подключи папку расширения.');
      connectButton.hidden = false;
      $('updateHint').textContent = 'Нужно выбрать папку chromium (или firefox), из которой загружено расширение.';
    }
  } else {
    setUpdateStatus('Установлена версия ' + current + '. Автообновление папки работает в Chrome, Edge, Opera и других Chromium-браузерах.');
    actions.hidden = true;
  }
}

async function runUpdateIfAvailable(handle) {
  setUpdateStatus('Проверяю обновления…');
  const info = await checkForUpdate();
  if (!info) {
    await ext.storage.local.set({ updateStatus: { available: false, latest: ext.runtime.getManifest().version, error: '', needPermission: false } });
    await refreshUpdateUi();
    return;
  }
  setUpdateStatus('Скачиваю версию ' + info.version + '…');
  const version = await applyUpdate(handle, info);
  await ext.storage.local.set({ updateStatus: { available: false, latest: version, applied: version, error: '', needPermission: false } });
  setUpdateStatus('Версия ' + version + ' установлена. Перезагружаю расширение…');
  ext.runtime.reload();
}

async function applyUpdateWithHandle(handle) {
  if (updateBusy) return;
  updateBusy = true;
  try {
    let permission = 'prompt';
    try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch {}
    if (permission !== 'granted') {
      try { permission = await handle.requestPermission({ mode: 'readwrite' }); } catch {}
    }
    if (permission !== 'granted') {
      setUpdateStatus('Без разрешения на запись в папку расширение не сможет обновиться.', true);
      return;
    }
    await runUpdateIfAvailable(handle);
  } catch (error) {
    setUpdateStatus('Не удалось обновить расширение: ' + String((error && error.message) || error), true);
  } finally {
    updateBusy = false;
  }
}

async function connectFolderAndUpdate() {
  if (updateBusy || typeof showDirectoryPicker !== 'function') return;
  updateBusy = true;
  try {
    const handle = await showDirectoryPicker({ id: 'vfokuse-extension', mode: 'readwrite' });
    await validateExtensionFolder(handle);
    await saveDirHandle(handle);
    let permission = 'prompt';
    try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch {}
    if (permission !== 'granted') {
      try { permission = await handle.requestPermission({ mode: 'readwrite' }); } catch {}
    }
    if (permission !== 'granted') {
      setUpdateStatus('Без разрешения на запись в папку автообновление не включить.', true);
      return;
    }
    await runUpdateIfAvailable(handle);
  } catch (error) {
    if (String((error && error.name) || '') === 'AbortError') {
      await refreshUpdateUi();
      return;
    }
    setUpdateStatus('Не удалось подключить папку: ' + String((error && error.message) || error), true);
  } finally {
    updateBusy = false;
  }
}

async function initUpdates() {
  $('extVersion').textContent = ext.runtime.getManifest().version;
  try {
    await refreshUpdateUi();
    const result = await ext.runtime.sendMessage({ type: 'vfokuse-check-updates' });
    if (result && result.applied) return;
    await refreshUpdateUi();
  } catch (error) {
    setUpdateStatus('Не удалось проверить обновления: ' + String((error && error.message) || error), true);
  }
}

$('checkUpdate').onclick = async () => {
  if (updateBusy) return;
  updateBusy = true;
  setUpdateStatus('Проверяю обновления…');
  try {
    const result = await ext.runtime.sendMessage({ type: 'vfokuse-check-updates' });
    if (result && result.applied) {
      setUpdateStatus('Версия ' + result.version + ' установлена. Перезагружаю расширение…');
      return;
    }
    await refreshUpdateUi();
  } catch (error) {
    setUpdateStatus('Не удалось проверить обновления: ' + String((error && error.message) || error), true);
  } finally {
    updateBusy = false;
  }
};

$('connectFolder').onclick = () => { void connectFolderAndUpdate(); };
$('applyUpdate').onclick = async () => {
  const { handle } = await updateHandleState();
  if (!handle) {
    await connectFolderAndUpdate();
    return;
  }
  await applyUpdateWithHandle(handle);
};
$('updateBannerBtn').onclick = async () => {
  if (typeof showDirectoryPicker !== 'function') {
    const url = updateStatus.download || 'https://github.com/nuuriii-code/v-fokuse/releases/latest';
    try { await ext.tabs.create({ url }); } catch {}
    return;
  }
  const { handle } = await updateHandleState();
  if (!handle) {
    await connectFolderAndUpdate();
    return;
  }
  await applyUpdateWithHandle(handle);
};

void initUpdates();
init();
