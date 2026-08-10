# 川島第一町内会ホームページ

横浜市保土ケ谷区 川島第一町内会の公式ホームページのソースです。
GitHub Pages で公開され、GitHub Actions が自動でビルド・デプロイします。

公開URL: https://kanaigon-cloud.github.io/kawashima-d1/

---

> 🔖 **作業を再開する人はまず [docs/次にやること.md](docs/次にやること.md) を読んでください。**
> いまどこまで終わっていて、次に何をすればいいかが書いてあります。

---

## いちばん大事なこと（運用する人向け）

**お知らせを載せるのに、このリポジトリを触る必要はありません。**

1. 回覧板をスマホでスキャンして、Google ドライブの **`00_投入BOX`** に入れる
2. 15分ほどでスプレッドシートに記事の下書きができる（生成AIが読み取ります）
3. 内容を確認して **「公開」列にチェック** を入れる
4. 1日3回の自動同期でサイトに反映される

くわしくは **[docs/運用マニュアル.md](docs/運用マニュアル.md)** を読んでください。

---

## 開発する人向け

### 動かす

```bash
node tools/build.mjs      # dist/ にサイトを生成
node tools/serve.mjs      # http://localhost:4173 で確認
```

その他のコマンド:

```bash
node tools/make-icons.mjs     # 仮アイコン/OGP画像を作り直す
node tools/sync-notices.mjs   # スプレッドシートからお知らせを取り込む
```

追加インストールは不要です（Node.js 20以上の標準機能だけで動きます）。

### フォルダ構成

```
data/                   ← ここを直せばサイトが変わる
  site.json               団体名・住所・色・座標・ゴミ収集日・称号など固有情報の唯一の置き場所
  events.json             年間行事予定
  notices-manual.json     手で書くお知らせ（自動同期で消えない）
  notices.json            スプレッドシートから自動生成（手で編集しない）

src/
  layouts/base.html       全ページ共通の外枠（head / PWA / 構造化データ）
  partials/               ヘッダー・フッター
  pages/                  各ページの中身（PAGEメタ + 本文）
  assets/css/site.css     共通スタイル（色は site.json から注入）
  assets/js/site.js       共通スクリプト（機能は要素があるページだけ動く）
  assets/img/             画像・アイコン
  static/                 dist 直下にそのままコピーしたいファイル

tools/
  build.mjs               ビルド（テンプレ合成 + 検索/サイトマップ/SW/ics 自動生成 + リンクチェック）
  sync-notices.mjs        スプレッドシート → data/notices.json
  make-icons.mjs          仮アイコン生成
  serve.mjs               ローカル確認用サーバー

apps-script/Code.gs       Google Apps Script のソース（Drive監視・AI記事化・フォーム生成・API）

.github/workflows/
  deploy.yml              push / 手動 でビルド＆公開
  sync-notices.yml        1日3回 お知らせを同期 → 変更があれば公開
```

### 自動生成されるもの（手で作らない）

`build.mjs` が毎回作り直します。元サイトで手作業になっていた部分です。

- `search-data.js` … サイト内検索のインデックス（全ページ本文 + お知らせ本文）
- `sitemap.xml` / `robots.txt`
- `service-worker.js` … キャッシュ名にビルド時刻を自動で入れるので、更新が確実に届く
- `manifest.webmanifest`
- `events.ics` … 行事予定のカレンダー購読ファイル
- `link-report.json` … 内部リンク切れの検査結果（1件でもあればビルドが失敗します）

### ページを1枚足すには

`src/pages/` に HTML を置くだけです。ヘッダー・フッター・PWA・検索・サイトマップには自動で載ります。

```html
<!--PAGE
{ "title": "ページ名", "description": "説明文", "group": "その他" }
-->
<section class="section">
  <div class="wrap">
    <h1 class="page-title">ページ名</h1>
  </div>
</section>
```

メタに `"noindex": true` を足すと、検索・サイトマップ・sitemap.xml から外れます（`admin.html` がそれです）。

### テンプレートの書き方

```
{{ org.name }}                値を入れる（HTMLエスケープあり）
{{{ this.bodyHtml }}}         そのまま入れる
{{> header }}                 partial を差し込む
{{#if x}} … {{else}} … {{/if}}
{{#each notices.latest}} {{ this.title }} {{/each}}
```

使える変数: `org` `site` `colors` `geo` `garbage` `nav` `footerLinks` `externalLinks`
`contact` `reaction`（= data/site.json）、`notices`（`all` `chonaikai` `local` `latest`）、
`events`（`all` `upcoming` `top` `featured` `past` `byId`）、`page`、`build`、`pages`。
