#!/usr/bin/env node
/**
 * スプレッドシート（Apps Script）から「公開」チェック済みのお知らせを取ってきて
 * data/notices.json に書き出します。
 *
 *   node tools/sync-notices.mjs
 *
 * 接続先は data/site.json の api.appsScriptUrl です。
 * URLが未設定なら、何もせず正常終了します（サイトは手書きのお知らせだけで動きます）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'data', 'site.json');
const OUT = path.join(ROOT, 'data', 'notices.json');

const site = JSON.parse(fs.readFileSync(SITE, 'utf8'));
const url = (site.api && site.api.appsScriptUrl) || '';

if (!url || !/^https:\/\/script\.google\.com\//.test(url)) {
  console.log('ℹ️  api.appsScriptUrl が未設定です。同期をスキップしました。');
  process.exit(0);
}

const endpoint = `${url}${url.includes('?') ? '&' : '?'}action=notices&_=${Date.now()}`;

let res;
try {
  res = await fetch(endpoint, { redirect: 'follow', headers: { accept: 'application/json' } });
} catch (e) {
  console.error(`❌ 接続に失敗しました: ${e.message}`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`❌ Apps Script が ${res.status} を返しました。ウェブアプリのアクセス権が「全員」になっているか確認してください。`);
  process.exit(1);
}

const text = await res.text();
let json;
try {
  json = JSON.parse(text);
} catch {
  console.error('❌ JSONとして読めませんでした。先頭200文字:\n' + text.slice(0, 200));
  process.exit(1);
}
if (!json.ok) {
  console.error(`❌ Apps Script からエラーが返りました: ${json.error || '(不明)'}`);
  process.exit(1);
}

const items = (json.items || [])
  .filter((n) => n && n.id && n.title)
  .map((n) => ({
    id: String(n.id),
    board: n.board === 'local' ? 'local' : 'chonaikai',
    category: n.category || 'お知らせ',
    title: n.title,
    body: n.body || '',
    start: n.start || '',
    expire: n.expire || '',
    eventLabel: n.eventLabel || '',
    linkUrl: n.linkUrl || '',
    formUrl: n.formUrl || '',
  }));

const next = {
  _comment: 'このファイルは tools/sync-notices.mjs が自動生成します。手で編集しても次の同期で上書きされます。手で残したいお知らせは data/notices-manual.json に書いてください。',
  generatedAt: json.updatedAt || '',
  source: 'spreadsheet',
  items,
};

// 中身が変わっていないなら書き換えない（無駄なコミットを作らないため）
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
const same = prev && JSON.stringify(prev.items || []) === JSON.stringify(items);

if (same) {
  console.log(`✅ 変更はありません（公開中 ${items.length}件）。`);
} else {
  fs.writeFileSync(OUT, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`✅ data/notices.json を更新しました（公開中 ${items.length}件）。`);
}

// GitHub Actions に変更の有無を伝える
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${same ? 'false' : 'true'}\ncount=${items.length}\n`);
}
