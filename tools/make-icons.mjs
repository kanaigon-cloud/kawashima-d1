#!/usr/bin/env node
/**
 * アイコン・OGP画像の仮生成スクリプト（外部ライブラリ不要）
 *   node tools/make-icons.mjs
 *
 * data/site.json の色を使って、「一」をかたどったシンプルなマークを PNG で書き出します。
 * 正式なロゴができたら src/assets/img/ の同名ファイルを上書きしてください（このスクリプトは再実行不要）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src', 'assets', 'img');
const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'site.json'), 'utf8'));

const hex = (h) => {
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
};

/* ---- PNG エンコーダ（RGBA 8bit） ---- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---- 描画ヘルパ ---- */
function canvas(w, h, bg) {
  const buf = Buffer.alloc(w * 4 * h);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = bg[0]; buf[i * 4 + 1] = bg[1]; buf[i * 4 + 2] = bg[2]; buf[i * 4 + 3] = 255;
  }
  return buf;
}
function rect(buf, w, x0, y0, rw, rh, color, radius = 0) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      if (radius > 0) {
        const dx = Math.max(x0 + radius - x, x - (x0 + rw - 1 - radius), 0);
        const dy = Math.max(y0 + radius - y, y - (y0 + rh - 1 - radius), 0);
        if (dx * dx + dy * dy > radius * radius) continue;
      }
      const i = (y * w + x) * 4;
      buf[i] = color[0]; buf[i + 1] = color[1]; buf[i + 2] = color[2]; buf[i + 3] = 255;
    }
  }
}
/** 縦グラデーションの角丸四角 */
function gradRect(buf, w, x0, y0, rw, rh, c1, c2, radius) {
  for (let y = y0; y < y0 + rh; y++) {
    const t = (y - y0) / Math.max(1, rh - 1);
    const c = [0, 1, 2].map((k) => Math.round(c1[k] + (c2[k] - c1[k]) * t));
    rect(buf, w, x0, y, rw, 1, c, 0);
  }
  // 角を背景色で削る
  if (radius > 0) {
    for (let y = y0; y < y0 + rh; y++) {
      for (let x = x0; x < x0 + rw; x++) {
        const dx = Math.max(x0 + radius - x, x - (x0 + rw - 1 - radius), 0);
        const dy = Math.max(y0 + radius - y, y - (y0 + rh - 1 - radius), 0);
        if (dx * dx + dy * dy > radius * radius) {
          const i = (y * w + x) * 4;
          buf[i + 3] = 0;
        }
      }
    }
  }
}

const primary = hex(site.colors.primary);
const primaryDark = hex(site.colors.primaryDark);
const accent = hex(site.colors.accent);
const paper = hex(site.colors.paper);
const bg = hex(site.colors.bg);

/** アプリアイコン：グラデーションの角丸square に「一」（白い横棒）＋アクセントの下線 */
function makeIcon(size) {
  const buf = canvas(size, size, bg);
  const pad = Math.round(size * 0.06);
  gradRect(buf, size, pad, pad, size - pad * 2, size - pad * 2, primary, primaryDark, Math.round(size * 0.22));
  // 「一」
  const barW = Math.round(size * 0.52);
  const barH = Math.round(size * 0.10);
  rect(buf, size, Math.round((size - barW) / 2), Math.round(size * 0.44), barW, barH, paper, Math.round(barH / 2));
  // アクセントの下線
  const aW = Math.round(size * 0.22);
  const aH = Math.round(size * 0.045);
  rect(buf, size, Math.round((size - aW) / 2), Math.round(size * 0.66), aW, aH, accent, Math.round(aH / 2));
  return encodePng(size, size, buf);
}

/** OGP画像：淡い背景 + 左にマーク + 右に色帯（文字は入れられないので図形のみ） */
function makeOgp() {
  const w = 1200; const h = 630;
  const buf = canvas(w, h, bg);
  rect(buf, w, 0, 0, w, 14, primary);
  rect(buf, w, 0, h - 14, w, 14, accent);
  gradRect(buf, w, 90, 175, 280, 280, primary, primaryDark, 62);
  rect(buf, w, 90 + 68, 175 + 122, 144, 28, paper, 14);
  rect(buf, w, 90 + 110, 175 + 186, 60, 13, accent, 6);
  // 右側にテキスト行を模した帯
  rect(buf, w, 440, 236, 560, 34, primaryDark, 17);
  rect(buf, w, 440, 300, 430, 22, [150, 175, 190], 11);
  rect(buf, w, 440, 344, 360, 22, [180, 200, 212], 11);
  return encodePng(w, h, buf);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon-192.png'), makeIcon(192));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), makeIcon(512));
fs.writeFileSync(path.join(OUT, 'logo.png'), makeIcon(256));
fs.writeFileSync(path.join(OUT, 'ogp.png'), makeOgp());

console.log('✅ 仮アイコンを生成しました → src/assets/img/');
console.log('   icon-192.png / icon-512.png / logo.png / ogp.png');
console.log('   正式なロゴができたら、同じファイル名で上書きしてください。');
