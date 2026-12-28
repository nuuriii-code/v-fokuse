// Извлечение основного текста статьи со страницы (эвристика в духе Readability).
// Функция полностью самодостаточна: popup передаёт её в scripting.executeScript,
// поэтому внутри нельзя ссылаться на внешние переменные и функции.
function extractArticle() {
  const norm = value => String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\r\n?/g, '\n');
  const cleanLine = value => norm(value).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
  const cleanText = value => {
    const lines = norm(value).split('\n').map(line => line.replace(/[ \t\f\v]+/g, ' ').trim());
    const out = [];
    for (const line of lines) {
      if (!line) {
        if (out.length && out[out.length - 1] !== '') out.push('');
      } else {
        out.push(line);
      }
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n');
  };
  const selection = cleanText(window.getSelection ? window.getSelection().toString() : '');
  const siteName = location.hostname.replace(/^www\./i, '');
  const pageUrl = location.href;

  const STRONG_RE = /(?:^|[\s_-])(?:comments?|sidebar|footer|nav|navbar|navigation|menu|share|sharing|related|promo|advert|ads?|banner|cookies?|subscribe|breadcrumbs?|pagination|pager|social|widgets?|toolbar|popups?|modals?|recommend(?:ed|ations?)?|newsletters?|signin|signup|login|search|references?|refs|reflist|mw-references?|footnotes?|bibliography|citations?|sources?|infobox|navbox|ambox|metadata|catlinks|mw-editsection|printfooter)(?:[\s_-]|$)/gi;
  const POS_RE = /(?:^|[\s_-])(?:article|content|entry|post|story|text|main|body|prose|rich|markdown|blog)(?:[\s_-]|$)/gi;
  const SKIP_SELECTOR = 'nav, header, footer, aside, form, script, style, noscript, svg, canvas, template, dialog, [hidden], [aria-hidden="true"], [role="navigation"], [role="complementary"], [role="contentinfo"], [role="banner"], [role="search"], [role="dialog"], [role="menu"], [role="menubar"], [role="toolbar"], [role="tablist"]';
  const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figcaption,td';
  const BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'PRE', 'FIGCAPTION', 'TD']);
  const LONG_TAGS = new Set(['P', 'LI', 'BLOCKQUOTE', 'PRE', 'TD']);
  const MAX_CHARS = 300000;

  const countMatches = (text, re) => (text.match(re) || []).length;
  const hint = el => String((typeof el.className === 'string' ? el.className : '') || '') + ' ' + String(el.id || '');
  const isBadHint = el => {
    if (el.matches && el.matches('article, main, body')) return false;
    const text = hint(el);
    if (!text.trim()) return false;
    const negative = countMatches(text, STRONG_RE);
    if (!negative) return false;
    return negative >= countMatches(text, POS_RE);
  };
  const visible = el => {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };
  const linkDensity = (el, textLength) => {
    if (!textLength) return 0;
    let linkLength = 0;
    for (const link of el.querySelectorAll('a')) linkLength += (link.innerText || link.textContent || '').trim().length;
    return Math.min(1, linkLength / textLength);
  };
  const isBlockBad = (el, root) => {
    if (el.closest(SKIP_SELECTOR)) return true;
    for (let node = el; node && node !== root && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (isBadHint(node)) return true;
    }
    return !visible(el);
  };
  const comparable = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  // 1. Оценка контейнеров по абзацам внутри них.
  const scores = new Map();
  const lengths = new Map();
  const blocks = Array.from(document.querySelectorAll(BLOCK_SELECTOR));
  for (const el of blocks) {
    const tag = el.tagName;
    if (!LONG_TAGS.has(tag)) continue;
    if (isBlockBad(el, null)) continue;
    const text = cleanLine(el.innerText || el.textContent || '');
    if (text.length < (tag === 'LI' ? 40 : 25)) continue;
    if (linkDensity(el, text.length) > 0.65) continue;
    const commas = (text.match(/[,;:—–]/g) || []).length;
    // Списки — слабый признак статьи: так ссылки и примечания не перебивают обычные абзацы.
    const kind = tag === 'LI' ? 0.35 : 1;
    const value = (1 + Math.min(text.length / 100, 3) + Math.min(commas, 4) * 0.5) * kind;
    const parent = el.parentElement;
    const grand = parent && parent.parentElement;
    if (parent && parent !== document.body && parent.tagName !== 'HTML') {
      scores.set(parent, (scores.get(parent) || 0) + value);
      lengths.set(parent, (lengths.get(parent) || 0) + text.length);
    }
    if (grand && grand !== document.body && grand.tagName !== 'HTML') {
      scores.set(grand, (scores.get(grand) || 0) + value * 0.5);
      lengths.set(grand, (lengths.get(grand) || 0) + text.length);
    }
  }

  let best = null;
  let bestScore = -Infinity;
  for (const [el, raw] of scores) {
    if (el.closest(SKIP_SELECTOR)) continue;
    let weight = raw;
    const text = hint(el);
    weight += countMatches(text, POS_RE) * 25 - countMatches(text, STRONG_RE) * 30;
    if (el.tagName === 'ARTICLE') weight += 30;
    else if (el.tagName === 'MAIN' || el.getAttribute('role') === 'main') weight += 20;
    if (isBadHint(el)) weight -= 60;
    if ((lengths.get(el) || 0) < 200) weight -= 10;
    if (weight > bestScore) { bestScore = weight; best = el; }
  }

  // 2. Заголовок: h1 внутри статьи, затем og:title, затем document.title без названия сайта.
  const pickTitle = () => {
    const firstHeading = root => {
      if (!root) return '';
      const heading = root.matches && root.matches('h1') ? root : root.querySelector('h1');
      return heading ? cleanLine(heading.innerText || heading.textContent) : '';
    };
    let title = firstHeading(best);
    if (title.length < 3) title = firstHeading(document.querySelector('article, main, [role="main"]'));
    if (title.length < 3) {
      const meta = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
      title = cleanLine(meta && meta.getAttribute('content'));
    }
    if (title.length < 3) title = cleanLine(document.title);
    if (title.length < 3) title = firstHeading(document.body);
    if (title.length > 300) title = title.slice(0, 300).trim();
    if (!title) title = 'Статья';
    return title;
  };
  let title = pickTitle();
  if (!best) {
    // Если h1 нашёлся только на странице, а не в статье, берём его как заголовок.
    const scoped = document.querySelector('article h1, main h1, [role="main"] h1');
    if (scoped) {
      const candidate = cleanLine(scoped.innerText || scoped.textContent);
      if (candidate.length >= 3) title = candidate.slice(0, 300);
    }
  }
  if (title === cleanLine(document.title)) {
    const parts = title.split(/\s+[|—–·•-]\s+/);
    if (parts.length > 1) {
      const host = siteName.split('.')[0].toLowerCase();
      const last = parts[parts.length - 1].toLowerCase();
      if (parts[0].length >= 12) title = parts[0];
      else if (host && (last.includes(host) || host.includes(last))) title = parts.slice(0, -1).join(' — ');
    }
    title = title.trim().slice(0, 300) || 'Статья';
  }

  // 3. Сбор текста из выбранного контейнера (или из body как запасной вариант).
  const collect = root => {
    if (!root) return '';
    const out = [];
    const accepted = new Set();
    const titleKey = comparable(title);
    const nodes = root.matches && root.matches(BLOCK_SELECTOR)
      ? [root, ...root.querySelectorAll(BLOCK_SELECTOR)]
      : Array.from(root.querySelectorAll(BLOCK_SELECTOR));
    for (const el of nodes) {
      if (!BLOCK_TAGS.has(el.tagName)) continue;
      if (isBlockBad(el, root)) continue;
      let nested = false;
      for (let node = el.parentElement; node && node !== root.parentElement; node = node.parentElement) {
        if (accepted.has(node)) { nested = true; break; }
      }
      if (nested) continue;
      let text;
      if (/^H[1-6]$/.test(el.tagName) && el.querySelector('.mw-editsection')) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('.mw-editsection').forEach(node => node.remove());
        text = cleanLine(clone.textContent || '');
      } else {
        text = cleanLine(el.innerText || el.textContent || '');
      }
      if (!text) continue;
      if (LONG_TAGS.has(el.tagName)) {
        if (text.length < 2) continue;
        if (text.length < 200 && linkDensity(el, text.length) > 0.7) continue;
      }
      if (!out.length && /^H[1-6]$/.test(el.tagName) && comparable(text) === titleKey) {
        accepted.add(el);
        continue;
      }
      accepted.add(el);
      out.push(text);
    }
    return cleanText(out.join('\n\n'));
  };

  let text = best ? collect(best) : '';
  if (text.replace(/\s+/g, ' ').trim().length < 200) text = collect(document.body);
  if (text.replace(/\s+/g, ' ').trim().length < 200 && document.body) text = cleanText(document.body.innerText || '');
  if (text.length > MAX_CHARS) {
    const cut = text.lastIndexOf('\n\n', MAX_CHARS);
    text = text.slice(0, cut > MAX_CHARS * 0.6 ? cut : MAX_CHARS).trimEnd() + '\n…';
  }
  text = text.trim();

  return {
    title,
    text,
    selection,
    siteName,
    url: pageUrl,
    words: text ? text.split(/\s+/u).length : 0,
  };
}
