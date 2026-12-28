'use strict';
// Общие функции расширения: адрес читалки и упаковка статьи в ссылку (#article=gz.<base64url>).
const DEFAULT_READER_URL = 'https://nuuriii-code.github.io/v-fokuse/';
const MAX_HASH_LENGTH = 1500000;

function normalizeReaderUrl(value) {
  let raw = String(value == null ? '' : value).trim();
  if (!raw) raw = DEFAULT_READER_URL;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'file:') return null;
  url.hash = '';
  url.search = '';
  if (!url.pathname.endsWith('/') && !/\.html?$/i.test(url.pathname)) url.pathname += '/';
  return url.href;
}

function countWords(text) {
  const trimmed = String(text || '').trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function gzipBytes(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildArticleUrl(readerUrl, article) {
  const base = normalizeReaderUrl(readerUrl);
  if (!base) throw new Error('Некорректный адрес читалки в настройках.');
  const title = String((article && article.title) || '').trim().slice(0, 300) || 'Статья';
  const text = String((article && article.text) || '').trim();
  if (!text) throw new Error('Нет текста статьи.');
  const payload = JSON.stringify({
    app: 'in-focus',
    version: 1,
    title,
    text,
    url: String((article && article.url) || ''),
  });
  const bytes = new TextEncoder().encode(payload);
  let hash;
  if (typeof CompressionStream === 'function') hash = 'gz.' + bytesToBase64Url(await gzipBytes(bytes));
  else hash = 'raw.' + bytesToBase64Url(bytes);
  const target = base + '#article=' + hash;
  if (target.length > MAX_HASH_LENGTH) {
    throw new Error('Статья слишком большая для ссылки. Выдели фрагмент поменьше или сохрани статью частями.');
  }
  return target;
}
