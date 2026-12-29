'use strict';
// Фоновая проверка обновлений расширения. В Chromium это service worker (importScripts),
// в Firefox — event page, где updater.js уже подключён манифестом.
if (typeof importScripts === 'function' && typeof checkForUpdate !== 'function') importScripts('updater.js');

const bgExt = globalThis.browser || globalThis.chrome;
const UPDATE_ALARM = 'vfokuse-update-check';

function ensureUpdateAlarm() {
  try {
    bgExt.alarms.create(UPDATE_ALARM, { delayInMinutes: 1, periodInMinutes: 360 });
  } catch {}
}

async function saveUpdateStatus(patch) {
  let previous = {};
  try { previous = (await bgExt.storage.local.get({ updateStatus: {} })).updateStatus || {}; } catch {}
  const next = { ...previous, ...patch, checkedAt: Date.now() };
  try { await bgExt.storage.local.set({ updateStatus: next }); } catch {}
  return next;
}

async function setUpdateBadge(available) {
  try {
    await bgExt.action.setBadgeBackgroundColor({ color: '#a43530' });
    await bgExt.action.setBadgeText({ text: available ? '1' : '' });
  } catch {}
}

async function checkUpdatesAndApply() {
  try {
    const info = await checkForUpdate();
    if (!info) {
      await saveUpdateStatus({ available: false, latest: currentExtensionVersion(), error: '', needPermission: false });
      await setUpdateBadge(false);
      return { available: false, current: currentExtensionVersion() };
    }
    await saveUpdateStatus({ available: true, latest: info.version, download: info.zip || '', error: '' });
    await setUpdateBadge(true);
    const handle = await loadDirHandle();
    if (handle) {
      let permission = 'prompt';
      try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch {}
      if (permission === 'granted') {
        const version = await applyUpdate(handle, info);
        await saveUpdateStatus({ available: false, latest: version, applied: version, error: '', needPermission: false });
        await setUpdateBadge(false);
        bgExt.runtime.reload();
        return { available: true, applied: true, version };
      }
      await saveUpdateStatus({ available: true, latest: info.version, needPermission: true, error: '' });
      return { available: true, applied: false, needPermission: true, version: info.version };
    }
    await saveUpdateStatus({ available: true, latest: info.version, needPermission: false, error: '' });
    return { available: true, applied: false, version: info.version };
  } catch (error) {
    const message = String((error && error.message) || error || 'неизвестная ошибка');
    await saveUpdateStatus({ error: message });
    return { available: false, error: message };
  }
}

bgExt.runtime.onInstalled.addListener(() => {
  ensureUpdateAlarm();
  checkUpdatesAndApply();
});
bgExt.runtime.onStartup.addListener(() => {
  ensureUpdateAlarm();
  checkUpdatesAndApply();
});
if (bgExt.alarms) {
  bgExt.alarms.get(UPDATE_ALARM).then(alarm => { if (!alarm) ensureUpdateAlarm(); }).catch(() => {});
  bgExt.alarms.onAlarm.addListener(alarm => {
    if (alarm && alarm.name === UPDATE_ALARM) checkUpdatesAndApply();
  });
}
bgExt.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Сообщения принимаем только от собственных страниц расширения (попап/настройки), не извне.
  if (!sender || sender.id !== bgExt.runtime.id) return false;
  const ownOrigin = bgExt.runtime.getURL('');
  if (sender.url && !String(sender.url).startsWith(ownOrigin)) return false;
  if (!message || typeof message.type !== 'string') return false;
  if (message.type === 'vfokuse-check-updates') {
    checkUpdatesAndApply().then(result => sendResponse(result)).catch(error => sendResponse({ error: String((error && error.message) || error) }));
    return true;
  }
  if (message.type === 'vfokuse-update-status') {
    bgExt.storage.local.get({ updateStatus: {} })
      .then(stored => sendResponse({ ...(stored.updateStatus || {}), current: currentExtensionVersion() }))
      .catch(error => sendResponse({ current: currentExtensionVersion(), error: String((error && error.message) || error) }));
    return true;
  }
  return false;
});
