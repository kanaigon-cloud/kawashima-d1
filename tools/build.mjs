#!/usr/bin/env node
/**
 * 川島第一町内会ホームページ ビルドスクリプト
 *
 * Node の標準ライブラリだけで動きます。追加インストールは不要です。
 *   node tools/build.mjs
 *
 * やること:
 *   src/pages/*.html  +  src/layouts/base.html  +  src/partials/*.html  +  data/*.json
 *     → dist/  (GitHub Pages にそのまま置ける静的サイト)
 *
 *   さらに以下を「自動生成」します（元サイトで手作業だったもの）
 *     - dist/search-data.js       サイト内検索インデックス
 *     - dist/sitemap.xml          サイトマップ
 *     - dist/robots.txt
 *     - dist/service-worker.js    キャッシュ名にビルド時刻を自動埋め込み
 *     - dist/manifest.webmanifest
 *     - dist/events.ics           行事予定のカレンダー購読ファイル
 *     - dist/data/*.json          ブラウザから読むデータ
 *     - dist/link-report.json     内部リンク切れチェック結果
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const DATA = path.join(ROOT, 'data');

/* ------------------------------------------------------------------ *
 * ごく小さなテンプレートエンジン
 *   {{ path }}          … HTMLエスケープして出力
 *   {{{ path }}}        … そのまま出力
 *   {{> partialName }}  … src/partials/partialName.html を差し込み
 *   {{#if path}} … {{else}} … {{/if}}
 *   {{#unless path}} … {{/unless}}
 *   {{#each path}} … {{ this.x }} {{@index}} … {{/each}}
 *   {{! コメント }}
 * ------------------------------------------------------------------ */

const TOKEN_RE = /\{\{\{\s*([^}]+?)\s*\}\}\}|\{\{\s*([#/>!]?)\s*([^}]*?)\s*\}\}/g;

function parse(src) {
  const root = { type: 'root', body: [] };
  const stack = [root];
  const target = (n) => (n.inAlt ? n.alt : n.body);
  let last = 0;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    const top = stack[stack.length - 1];
    if (m.index > last) target(top).push({ type: 'text', v: src.slice(last, m.index) });
    last = TOKEN_RE.lastIndex;

    if (m[1] !== undefined) { target(top).push({ type: 'raw', v: m[1] }); continue; }

    const sigil = m[2];
    const expr = m[3];
    if (sigil === '!') continue;
    if (sigil === '>') { target(top).push({ type: 'partial', v: expr }); continue; }
    if (sigil === '#') {
      const parts = expr.split(/\s+/);
      const node = { type: 'block', helper: parts[0], arg: parts.slice(1).join(' '), body: [], alt: [], inAlt: false };
      target(top).push(node);
      stack.push(node);
      continue;
    }
    if (sigil === '/') { stack.pop(); continue; }
    if (expr === 'else') { top.inAlt = true; continue; }
    target(top).push({ type: 'var', v: expr });
  }
  if (last < src.length) target(stack[stack.length - 1]).push({ type: 'text', v: src.slice(last) });
  return root;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function resolve(pathExpr, stack) {
  if (pathExpr === '.' || pathExpr === 'this') return stack[stack.length - 1];
  let expr = pathExpr;
  let startFromTop = false;
  if (expr.startsWith('this.')) { expr = expr.slice(5); startFromTop = true; }
  const keys = expr.split('.');
  const frames = startFromTop ? [stack[stack.length - 1]] : [...stack].reverse();
  for (const frame of frames) {
    if (frame === null || typeof frame !== 'object') continue;
    let cur = frame;
    let ok = true;
    for (const k of keys) {
      if (cur !== null && typeof cur === 'object' && k in cur) cur = cur[k];
      else { ok = false; break; }
    }
    if (ok) return cur;
  }
  return undefined;
}

function truthy(v) {
  if (Array.isArray(v)) return v.length > 0;
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  return true;
}

function render(nodes, stack, partials) {
  let out = '';
  for (const n of nodes) {
    switch (n.type) {
      case 'text': out += n.v; break;
      case 'raw': { const v = resolve(n.v, stack); out += v === undefined || v === null ? '' : String(v); break; }
      case 'var': { const v = resolve(n.v, stack); out += v === undefined || v === null ? '' : escapeHtml(v); break; }
      case 'partial': {
        const p = partials[n.v];
        if (p === undefined) throw new Error(`partial が見つかりません: ${n.v}`);
        out += render(p, stack, partials);
        break;
      }
      case 'block': {
        const v = resolve(n.arg, stack);
        if (n.helper === 'if') out += render(truthy(v) ? n.body : n.alt, stack, partials);
        else if (n.helper === 'unless') out += render(truthy(v) ? n.alt : n.body, stack, partials);
        else if (n.helper === 'each') {
          const arr = Array.isArray(v) ? v : [];
          if (arr.length === 0) { out += render(n.alt, stack, partials); break; }
          arr.forEach((item, i) => {
            const meta = { '@index': i, '@number': i + 1, '@first': i === 0, '@last': i === arr.length - 1 };
            out += render(n.body, [...stack, meta, item], partials);
          });
        } else throw new Error(`未知のブロック: ${n.helper}`);
        break;
      }
    }
  }
  return out;
}

function renderString(src, ctx, partials) {
  return render(parse(src).body, [ctx], partials);
}

/* ------------------------------------------------------------------ *
 * ユーティリティ
 * ------------------------------------------------------------------ */

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readText = (p) => fs.readFileSync(p, 'utf8');

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name);
    const d = path.join(to, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const pad = (n) => String(n).padStart(2, '0');
function jstNow() {
  return new Date(Date.now() + 9 * 3600 * 1000); // UTC+9 として扱う
}
function jstDateString(d = jstNow()) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function jstStamp(d = jstNow()) {
  return `${jstDateString(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ *
 * データの読み込みと整形
 * ------------------------------------------------------------------ */

function loadNotices() {
  const auto = fs.existsSync(path.join(DATA, 'notices.json')) ? readJson(path.join(DATA, 'notices.json')) : { items: [] };
  const manual = fs.existsSync(path.join(DATA, 'notices-manual.json')) ? readJson(path.join(DATA, 'notices-manual.json')) : { items: [] };
  const merged = [...(manual.items || []), ...(auto.items || [])];

  const seen = new Set();
  const today = jstDateString();

  const items = merged
    .filter((n) => n && n.id && n.title)
    .filter((n) => { if (seen.has(n.id)) return false; seen.add(n.id); return true; })
    .map((n) => {
      const start = n.start || n.startDate || '';
      let expire = n.expire || n.expireDate || '';
      if (!expire && start) {
        const d = new Date(`${start}T00:00:00Z`);
        if (!Number.isNaN(d.getTime())) {
          d.setUTCMonth(d.getUTCMonth() + 1);
          expire = jstDateString(d);
        }
      }
      return {
        ...n,
        board: n.board === 'local' ? 'local' : 'chonaikai',
        category: n.category || 'お知らせ',
        start,
        expire,
        bodyHtml: escapeHtml(n.body || '').replace(/\r?\n/g, '<br>'),
        bodyText: (n.body || '').replace(/\r?\n/g, ' '),
      };
    })
    .filter((n) => (!n.start || n.start <= today) && (!n.expire || n.expire >= today))
    .sort((a, b) => String(b.start).localeCompare(String(a.start)));

  return {
    all: items,
    chonaikai: items.filter((n) => n.board === 'chonaikai'),
    local: items.filter((n) => n.board === 'local'),
    latest: items.slice(0, 5),
    generatedAt: auto.generatedAt || '',
  };
}

function loadEvents() {
  const raw = fs.existsSync(path.join(DATA, 'events.json')) ? readJson(path.join(DATA, 'events.json')) : { items: [] };
  const today = jstDateString();
  const items = (raw.items || [])
    .filter((e) => e && e.id && e.title && e.start)
    .map((e) => {
      const sd = new Date(`${e.start}T00:00:00Z`);
      const valid = !Number.isNaN(sd.getTime());
      return {
        ...e,
        end: e.end || e.start,
        dateLabel: formatDateRange(e.start, e.end || e.start),
        mLabel: valid ? `${sd.getUTCMonth() + 1}月` : '',
        dLabel: valid ? String(sd.getUTCDate()) : '',
        wLabel: valid ? WD[sd.getUTCDay()] : '',
      };
    })
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const upcoming = items.filter((e) => e.end >= today);
  const byId = Object.fromEntries(items.map((e) => [e.id, e]));
  return {
    all: items,
    byId,
    upcoming,
    top: upcoming.slice(0, 5),
    featured: upcoming.filter((e) => e.featured).slice(0, 2),
    past: items.filter((e) => e.end < today).reverse(),
  };
}

const WD = ['日', '月', '火', '水', '木', '金', '土'];
function formatDateRange(start, end) {
  const f = (s) => {
    const d = new Date(`${s}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return s;
    return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WD[d.getUTCDay()]}）`;
  };
  if (!end || end === start) return f(start);
  const a = new Date(`${start}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()) {
    return `${f(start)}〜${b.getUTCDate()}日（${WD[b.getUTCDay()]}）`;
  }
  return `${f(start)}〜${f(end)}`;
}

/* ------------------------------------------------------------------ *
 * 生成物
 * ------------------------------------------------------------------ */

function buildIcs(site, events) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `PRODID:-//${site.org.name}//website//JA`,
    `X-WR-CALNAME:${site.org.name} 行事予定`,
    'X-WR-TIMEZONE:Asia/Tokyo',
  ];
  const stamp = `${jstDateString().replace(/-/g, '')}T000000Z`;
  for (const e of events.all) {
    const dtEnd = new Date(`${e.end}T00:00:00Z`);
    dtEnd.setUTCDate(dtEnd.getUTCDate() + 1); // 終日イベントの DTEND は翌日
    const fold = (s) => String(s).replace(/([,;\\])/g, '\\$1').replace(/\r?\n/g, '\\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.id}@${site.site.repo.replace('/', '.')}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${e.start.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${jstDateString(dtEnd).replace(/-/g, '')}`,
      `SUMMARY:${fold(e.title)}`,
      `DESCRIPTION:${fold([e.timeText, e.body].filter(Boolean).join(' / '))}`,
      `LOCATION:${fold(e.place || site.org.hallName)}`,
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function buildServiceWorker(version, precache) {
  return `/* 自動生成ファイル - tools/build.mjs が作ります。手で編集しないでください。 */
const CACHE_NAME = 'kawashima-d1-${version}';
const PRECACHE = ${JSON.stringify(precache, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isHtml = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');
  const isData = url.pathname.endsWith('.json');

  if (isHtml || isData) {
    // お知らせが古いまま出ないよう、HTML と データ はネットワーク優先
    event.respondWith(
      fetch(req)
        .then((res) => { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); return res; })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  // 画像・CSS・JS はキャッシュ優先
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE_NAME).then((c) => c.put(req, copy));
      return res;
    }).catch(() => hit))
  );
});
`;
}

/* ------------------------------------------------------------------ *
 * メイン
 * ------------------------------------------------------------------ */

function build() {
  const started = Date.now();
  const siteData = readJson(path.join(DATA, 'site.json'));
  const notices = loadNotices();
  const events = loadEvents();

  const version = jstStamp().replace(/[-: ]/g, '');
  const buildInfo = {
    version,
    date: jstDateString(),
    stamp: jstStamp(),
    year: jstNow().getUTCFullYear(),
  };

  // ---- partials ----
  const partials = {};
  for (const f of walk(path.join(SRC, 'partials'))) {
    if (!f.endsWith('.html')) continue;
    partials[path.basename(f, '.html')] = parse(readText(f)).body;
  }

  const layout = readText(path.join(SRC, 'layouts', 'base.html'));

  // ---- dist を作り直す ----
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  copyDir(path.join(SRC, 'assets'), path.join(DIST, 'assets'));
  copyDir(path.join(SRC, 'static'), DIST);

  // ---- ブラウザから読むデータを書き出す ----
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  const publicSite = {
    org: siteData.org, site: siteData.site, geo: siteData.geo, colors: siteData.colors,
    api: siteData.api, garbage: siteData.garbage, reaction: siteData.reaction,
    dailyMessages: siteData.dailyMessages, seasonalFlowers: siteData.seasonalFlowers,
    contact: siteData.contact, build: buildInfo,
  };
  fs.writeFileSync(path.join(DIST, 'data', 'site.json'), JSON.stringify(publicSite, null, 2));
  fs.writeFileSync(path.join(DIST, 'data', 'notices.json'), JSON.stringify({ generatedAt: notices.generatedAt, items: notices.all }, null, 2));
  fs.writeFileSync(path.join(DIST, 'data', 'events.json'), JSON.stringify({ items: events.all }, null, 2));

  // ---- ページを生成 ----
  const pageFiles = walk(path.join(SRC, 'pages')).filter((f) => f.endsWith('.html')).sort();
  const pages = [];

  for (const file of pageFiles) {
    const rel = path.relative(path.join(SRC, 'pages'), file).replace(/\\/g, '/');
    let src = readText(file);
    let meta = {};
    const fm = src.match(/^\s*<!--PAGE\s*([\s\S]*?)-->\s*/);
    if (fm) {
      try { meta = JSON.parse(fm[1]); }
      catch (err) { throw new Error(`${rel} のPAGEメタ(JSON)が壊れています: ${err.message}`); }
      src = src.slice(fm[0].length);
    }
    pages.push({ rel, src, meta });
  }

  const navPages = pages.filter((p) => !p.meta.noindex);
  const searchIndex = [];
  const linkSources = [];

  for (const p of pages) {
    const page = {
      ...p.meta,
      url: p.rel,
      title: p.meta.title || siteData.org.name,
      fullTitle: p.rel === 'index.html' ? `${siteData.org.name}｜${siteData.org.slogan}` : `${p.meta.title}｜${siteData.org.name}`,
      description: p.meta.description || siteData.site.description,
      canonical: `${siteData.site.baseUrl}/${p.rel === 'index.html' ? '' : p.rel}`,
      bodyClass: p.meta.bodyClass || '',
    };
    const ctx = { ...siteData, page, notices, events, build: buildInfo, pages: navPages.map((x) => ({ url: x.rel, title: x.meta.title, description: x.meta.description, group: x.meta.group || 'その他' })) };

    const content = renderString(p.src, ctx, partials);
    const html = renderString(layout, { ...ctx, content }, partials);

    const out = path.join(DIST, p.rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, html);

    if (!p.meta.noindex) {
      searchIndex.push({ title: page.title, url: `./${p.rel}`, text: stripTags(content).slice(0, 6000) });
    }
    // リンクチェックはスクリプト内の文字列を拾わないよう、<script> を除いてから走査する
    const htmlNoScript = html.replace(/<script[\s\S]*?<\/script>/gi, '');
    for (const m of htmlNoScript.matchAll(/(?:href|src)="([^"#?][^"]*)"/g)) {
      linkSources.push({ from: p.rel, to: m[1] });
    }
  }

  // お知らせ本文も検索対象に入れる
  for (const n of notices.all) {
    searchIndex.push({ title: n.title, url: `./community-info.html#${n.id}`, text: `${n.category} ${n.title} ${n.bodyText}` });
  }

  // ---- search-data.js ----
  fs.writeFileSync(path.join(DIST, 'search-data.js'), `window.SITE_SEARCH_INDEX = ${JSON.stringify(searchIndex)};\n`);

  // ---- sitemap.xml / robots.txt ----
  const urls = navPages.map((p) => `  <url>\n    <loc>${siteData.site.baseUrl}/${p.rel === 'index.html' ? '' : p.rel}</loc>\n    <lastmod>${buildInfo.date}</lastmod>\n  </url>`).join('\n');
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  fs.writeFileSync(path.join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /admin.html\n\nSitemap: ${siteData.site.baseUrl}/sitemap.xml\n`);

  // ---- manifest / service worker ----
  fs.writeFileSync(path.join(DIST, 'manifest.webmanifest'), JSON.stringify({
    name: `${siteData.org.name}ホームページ`,
    short_name: siteData.org.shortName,
    description: siteData.site.description,
    start_url: './index.html',
    scope: './',
    display: 'standalone',
    background_color: siteData.site.backgroundColor,
    theme_color: siteData.site.themeColor,
    lang: 'ja',
    icons: [
      { src: './assets/img/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: './assets/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  }, null, 2));

  fs.writeFileSync(path.join(DIST, 'service-worker.js'), buildServiceWorker(version, [
    './', './index.html', './assets/css/site.css', './assets/js/site.js', './manifest.webmanifest',
  ]));

  // ---- events.ics ----
  fs.writeFileSync(path.join(DIST, 'events.ics'), buildIcs(siteData, events));

  // ---- 内部リンクチェック ----
  const distFiles = new Set(walk(DIST).map((f) => path.relative(DIST, f).replace(/\\/g, '/')));
  const broken = [];
  for (const l of linkSources) {
    if (/^(https?:|mailto:|tel:|data:|\/\/)/i.test(l.to)) continue;
    const target = l.to.replace(/^\.\//, '').split(/[?#]/)[0];
    if (!target) continue;
    if (!distFiles.has(target)) broken.push(l);
  }
  fs.writeFileSync(path.join(DIST, 'link-report.json'), JSON.stringify({ checkedAt: buildInfo.stamp, total: linkSources.length, broken }, null, 2));

  fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

  // ---- 結果 ----
  console.log(`✅ ビルド完了 (${Date.now() - started}ms)`);
  console.log(`   ページ        : ${pages.length}`);
  console.log(`   お知らせ      : ${notices.all.length} 件 (町内会 ${notices.chonaikai.length} / 地域 ${notices.local.length})`);
  console.log(`   行事          : ${events.all.length} 件 (今後 ${events.upcoming.length})`);
  console.log(`   検索インデックス: ${searchIndex.length} 件`);
  console.log(`   バージョン    : ${version}`);
  if (broken.length) {
    console.log(`\n⚠️  内部リンク切れ ${broken.length} 件:`);
    for (const b of broken.slice(0, 20)) console.log(`   ${b.from} → ${b.to}`);
    process.exitCode = 1;
  } else {
    console.log(`   内部リンク    : ${linkSources.length} 件すべてOK`);
  }
}

build();
