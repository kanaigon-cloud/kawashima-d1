/**
 * ==========================================================================
 * 川島第一町内会ホームページ 自動化スクリプト（Google Apps Script）
 * ==========================================================================
 *
 * これ1本で次のことをします。
 *
 *   A. 回覧板の記事化（自動）
 *      Google ドライブの「00_投入BOX」に入れた写真・PDF を15分ごとに見に行き、
 *      Gemini（生成AI）で文字を読み取って記事の下書きをスプレッドシートに作ります。
 *
 *   B. 参加申込・アンケートフォームの自動作成
 *      スプレッドシートの「フォーム作成」列にチェックを入れると、
 *      その記事専用の Google フォームを作り、URL を書き戻します。
 *
 *   C. ホームページ向けの API（JSONP）
 *      お知らせの配信・訪問者カウンター・ページ別ランキング・
 *      「確認しました」ボタンの集計を返します。
 *
 * ---- 最初の設定（1回だけ） ----------------------------------------------
 *   1. スプレッドシートを1つ作り、そこから「拡張機能 → Apps Script」を開く
 *   2. このファイルの中身をすべて貼り付けて保存
 *   3. 「プロジェクトの設定 → スクリプト プロパティ」に次を登録
 *        GEMINI_API_KEY      … https://aistudio.google.com/apikey で取得したキー
 *        INBOX_FOLDER_ID     … 「00_投入BOX」フォルダのID（URLの /folders/ の後ろ）
 *        PUBLISHED_FOLDER_ID … 「01_公開資料」フォルダのID
 *   4. 関数 setup を1回実行（シートと定期実行トリガーが自動で作られます）
 *   5. 「デプロイ → 新しいデプロイ → 種類: ウェブアプリ」
 *        次のユーザーとして実行: 自分
 *        アクセスできるユーザー: 全員
 *      → 出てきた /exec で終わる URL を、サイトの data/site.json の
 *        api.appsScriptUrl に貼る
 *
 *   くわしい手順は docs/Google設定手順.md を見てください。
 * ==========================================================================
 */

/* ========================================================================
   設定
   ======================================================================== */

var SHEET_ARTICLES = '記事';
var SHEET_PAGEVIEWS = 'アクセス記録';
var SHEET_REACTIONS = '確認ボタン';
var SHEET_LOG = '処理ログ';

/** 記事シートの列（1始まり）。順番を変えるときはここも直してください。 */
var COL = {
  PUBLISH: 1,        // 公開（チェックボックス）
  ID: 2,             // 記事ID（自動）
  BOARD: 3,          // 掲載板 chonaikai / local
  CATEGORY: 4,       // カテゴリ
  TITLE: 5,          // タイトル
  BODY: 6,           // 本文
  START: 7,          // 掲載開始日
  EXPIRE: 8,         // 掲載終了日
  EVENT_LABEL: 9,    // 開催日（表示用テキスト）
  LINK: 10,          // 資料リンク
  FORM_URL: 11,      // 申込フォームURL
  FORM_MAKE: 12,     // フォーム作成（チェックボックス）
  FORM_ITEMS: 13,    // フォームの質問（改行区切り。空なら参加可否の定型）
  SOURCE: 14,        // 元ファイル
  IMPORTED_AT: 15,   // 取込日時
  AI_NOTE: 16,       // AIメモ（信頼度・注意点）
  PRIVATE: 17,       // 個人情報（本文から退避したもの・サイトには出しません）
};

var HEADERS = [
  '公開', '記事ID', '掲載板', 'カテゴリ', 'タイトル', '本文', '掲載開始日', '掲載終了日',
  '開催日(表示用)', '資料リンク', '申込フォームURL', 'フォーム作成', 'フォームの質問',
  '元ファイル', '取込日時', 'AIメモ', '個人情報(非公開)',
];

var GEMINI_MODEL = 'gemini-2.5-flash';
var TZ = 'Asia/Tokyo';

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

/* ========================================================================
   セットアップ
   ======================================================================== */

/** 最初に1回だけ実行してください。シートと定期実行トリガーを用意します。 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var sh = ss.getSheetByName(SHEET_ARTICLES);
  if (!sh) sh = ss.insertSheet(SHEET_ARTICLES);
  if (sh.getLastRow() === 0 || String(sh.getRange(1, 1).getValue()) !== HEADERS[0]) {
    sh.clear();
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  }
  sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#e8f1f6');
  sh.setFrozenRows(1);
  sh.getRange(2, COL.PUBLISH, 500, 1).insertCheckboxes();
  sh.getRange(2, COL.FORM_MAKE, 500, 1).insertCheckboxes();
  sh.setColumnWidth(COL.TITLE, 260);
  sh.setColumnWidth(COL.BODY, 460);

  ensureSheet_(SHEET_PAGEVIEWS, ['日時', '日付', '訪問者ID', 'パス', 'タイトル', '重複防止キー']);
  ensureSheet_(SHEET_REACTIONS, ['日時', '記事ID', '訪問者ID', '重複防止キー']);
  ensureSheet_(SHEET_LOG, ['日時', '種別', '内容']);

  // 既存のトリガーを消してから作り直す
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'onNewScan') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onNewScan').timeBased().everyMinutes(15).create();

  log_('setup', '初期設定を完了しました。');
  SpreadsheetApp.getActive().toast('セットアップが完了しました。', '川島第一町内会', 8);
}

function ensureSheet_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function log_(kind, message) {
  try {
    ensureSheet_(SHEET_LOG, ['日時', '種別', '内容'])
      .appendRow([new Date(), kind, String(message).slice(0, 2000)]);
  } catch (e) { /* ログが書けなくても本処理は続行 */ }
}

/** スプレッドシートに操作メニューを足します（シートを開いたとき自動実行） */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('町内会HP')
    .addItem('① 初期設定を実行', 'setup')
    .addItem('② 投入BOXを今すぐ読み込む', 'onNewScan')
    .addItem('③ チェックした行のフォームを作る', 'createFormsForCheckedRows')
    .addSeparator()
    .addItem('公開中のお知らせを確認（JSON）', 'previewNotices')
    .addToUi();
}

/* ========================================================================
   A. 回覧板の記事化
   ======================================================================== */

/** 15分ごとに自動実行。投入BOXの新しいファイルを記事の下書きにします。 */
function onNewScan() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var inboxId = prop_('INBOX_FOLDER_ID');
    var apiKey = prop_('GEMINI_API_KEY');
    if (!inboxId) { log_('error', 'INBOX_FOLDER_ID が未設定です。'); return; }
    if (!apiKey) { log_('error', 'GEMINI_API_KEY が未設定です。'); return; }

    var inbox = DriveApp.getFolderById(inboxId);
    var files = inbox.getFiles();
    var processed = 0;

    while (files.hasNext() && processed < 5) { // 1回の実行で最大5件（実行時間制限のため）
      var file = files.next();
      var mime = file.getMimeType();
      if (mime.indexOf('image/') !== 0 && mime !== 'application/pdf') continue;

      try {
        importOneFile_(file, apiKey);
        processed++;
      } catch (e) {
        log_('error', file.getName() + ' の取り込みに失敗: ' + e);
      }
    }
    if (processed > 0) log_('import', processed + '件を取り込みました。');
  } finally {
    lock.releaseLock();
  }
}

function importOneFile_(file, apiKey) {
  var blob = file.getBlob();
  var result = askGemini_(blob, apiKey);

  // 公開資料フォルダへ移し、閲覧リンクを作る
  var link = '';
  var pubId = prop_('PUBLISHED_FOLDER_ID');
  if (pubId) {
    var pub = DriveApp.getFolderById(pubId);
    file.moveTo(pub);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      link = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    } catch (e) {
      log_('warn', '共有設定に失敗（組織のポリシーの可能性）: ' + file.getName());
    }
  }

  var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var id = makeArticleId_(result.title, today);

  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ARTICLES);
  var row = [];
  row[COL.PUBLISH - 1] = false;                     // 人が確認するまで未公開
  row[COL.ID - 1] = id;
  row[COL.BOARD - 1] = result.board || 'chonaikai';
  row[COL.CATEGORY - 1] = result.category || 'お知らせ';
  row[COL.TITLE - 1] = result.title || '（タイトルを入力してください）';
  row[COL.BODY - 1] = result.body || '';
  row[COL.START - 1] = result.startDate || today;
  row[COL.EXPIRE - 1] = result.expireDate || '';
  row[COL.EVENT_LABEL - 1] = result.eventLabel || '';
  row[COL.LINK - 1] = link;
  row[COL.FORM_URL - 1] = '';
  row[COL.FORM_MAKE - 1] = false;
  row[COL.FORM_ITEMS - 1] = (result.suggestedQuestions || []).join('\n');
  row[COL.SOURCE - 1] = file.getName();
  row[COL.IMPORTED_AT - 1] = new Date();
  row[COL.AI_NOTE - 1] = [result.confidence ? '読み取り信頼度: ' + result.confidence : '',
                          result.note || '',
                          result.needsForm ? '※ 参加申込・アンケートが必要そうです。「フォーム作成」にチェックを。' : ''
                         ].filter(String).join(' / ');
  row[COL.PRIVATE - 1] = (result.personalInfo || []).join(' / ');

  for (var i = 0; i < HEADERS.length; i++) if (row[i] === undefined) row[i] = '';
  sh.appendRow(row);

  var last = sh.getLastRow();
  sh.getRange(last, COL.PUBLISH).insertCheckboxes();
  sh.getRange(last, COL.FORM_MAKE).insertCheckboxes();
  sh.getRange(last, 1, 1, HEADERS.length).setBackground('#fff9e6'); // 未確認の目印
}

/** タイトルからローマ字IDが作れないので、日付＋連番＋短いハッシュで安定したIDにします */
function makeArticleId_(title, today) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(title) + today);
  var hex = digest.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  return 'n' + today.replace(/-/g, '') + '-' + hex.slice(0, 6);
}

/** Gemini に画像/PDF を渡して、記事の構造化データを受け取ります */
function askGemini_(blob, apiKey) {
  var prompt = [
    'あなたは日本の町内会（自治会）の広報担当です。',
    '添付は、町内会の回覧板・掲示物・行政からのお知らせを紙でスキャンしたものです。',
    'これを、町内会ホームページに掲載する「お知らせ記事」に書き起こしてください。',
    '',
    '【厳守すること】',
    '- 書かれていない情報を創作しない。読み取れない箇所は本文に「（judge読み取れませんでした）」と書かず、単に省く。',
    '- 個人名・電話番号・住所・メールアドレスは本文に含めず、personalInfo 配列に退避する。',
    '  ただし「町内会長」「班長」などの役職名だけ、公共施設の代表電話は本文に残してよい。',
    '- 本文は「です・ます」調。高齢の方が読みやすいよう、1文を短く、箇条書きを活用する。',
    '- 本文は200〜600文字程度。原文の表現を尊重しつつ、読みやすく整える。',
    '- 日付は必ず西暦の YYYY-MM-DD 形式。年が書かれていない場合は今年（' + Utilities.formatDate(new Date(), TZ, 'yyyy') + '年）として推定する。',
    '- startDate は掲載を始めてよい日（原則きょう ' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd') + '）。',
    '- expireDate は掲載を終える日（イベントなら開催日の翌日、期限のないお知らせなら1〜2か月後）。',
    '- board は、町内会自身のお知らせなら "chonaikai"、行政・学校・警察・地域団体からのものなら "local"。',
    '- 申込・参加可否・出欠・アンケートの回収が必要そうな内容なら needsForm を true にし、',
    '  suggestedQuestions に質問文を3〜6個提案する（1行1問）。',
    '- confidence は読み取りの自信を "高" "中" "低" のいずれかで。手書き・かすれ・傾きがあれば "低"。',
    '- note には、担当者が確認すべき点（読み取りにくかった箇所、日付の推定根拠など）を1〜2文で。',
  ].join('\n');

  var payload = {
    contents: [{
      role: 'user',
      parts: [
        { inline_data: { mime_type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) } },
        { text: prompt },
      ],
    }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          body: { type: 'STRING' },
          category: { type: 'STRING' },
          board: { type: 'STRING' },
          startDate: { type: 'STRING' },
          expireDate: { type: 'STRING' },
          eventLabel: { type: 'STRING' },
          needsForm: { type: 'BOOLEAN' },
          suggestedQuestions: { type: 'ARRAY', items: { type: 'STRING' } },
          personalInfo: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'STRING' },
          note: { type: 'STRING' },
        },
        required: ['title', 'body', 'category', 'board', 'startDate'],
      },
    },
  };

  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL
    + ':generateContent?key=' + encodeURIComponent(apiKey);
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });

  var code = res.getResponseCode();
  if (code !== 200) throw new Error('Gemini API エラー (' + code + '): ' + res.getContentText().slice(0, 500));

  var json = JSON.parse(res.getContentText());
  var text = json.candidates && json.candidates[0] && json.candidates[0].content
    && json.candidates[0].content.parts && json.candidates[0].content.parts[0].text;
  if (!text) throw new Error('Gemini から本文を取得できませんでした。');
  return JSON.parse(text);
}

/* ========================================================================
   B. 参加申込・アンケートフォームの自動作成
   ======================================================================== */

/** 「フォーム作成」にチェックが入った行のフォームをまとめて作ります */
function createFormsForCheckedRows() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ARTICLES);
  var last = sh.getLastRow();
  if (last < 2) return;
  var values = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  var made = 0;

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (r[COL.FORM_MAKE - 1] !== true) continue;
    if (String(r[COL.FORM_URL - 1]).indexOf('http') === 0) continue; // すでに作成済み

    var url = createFormForArticle_(
      String(r[COL.TITLE - 1]),
      String(r[COL.FORM_ITEMS - 1] || ''),
      String(r[COL.EVENT_LABEL - 1] || '')
    );
    sh.getRange(i + 2, COL.FORM_URL).setValue(url);
    made++;
  }

  log_('form', made + '件のフォームを作成しました。');
  SpreadsheetApp.getActive().toast(made + '件のフォームを作成しました。', '川島第一町内会', 6);
}

function createFormForArticle_(title, questionsText, eventLabel) {
  var form = FormApp.create('【川島第一町内会】' + title);
  form.setDescription(
    (eventLabel ? '対象：' + eventLabel + '\n' : '')
    + 'お答えいただいた内容は、町内会の行事運営・集計のためだけに使用します。\n'
    + 'ホームページにお名前を掲載することはありません。'
  );
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false);

  var lines = questionsText.split('\n').map(function (s) { return s.trim(); }).filter(String);

  if (lines.length === 0) {
    // 標準の「参加可否」フォーム
    form.addMultipleChoiceItem().setTitle('ご参加いただけますか').setRequired(true)
      .setChoiceValues(['参加する', '参加しない', '未定']);
    form.addTextItem().setTitle('お名前（班・号棟など）').setRequired(true);
    form.addTextItem().setTitle('参加される人数（大人／子ども）').setRequired(false);
    form.addParagraphTextItem().setTitle('連絡事項があればご記入ください').setRequired(false);
  } else {
    lines.forEach(function (q) {
      // 「〜ますか」「〜できますか」のような可否質問は選択式、それ以外は自由記述
      if (/(ますか|できますか|しますか|希望|可否|出欠)/.test(q)) {
        form.addMultipleChoiceItem().setTitle(q).setChoiceValues(['はい', 'いいえ', '未定']).setRequired(false);
      } else {
        form.addTextItem().setTitle(q).setRequired(false);
      }
    });
  }

  // 回答を同じスプレッドシートに集める
  try {
    form.setDestination(FormApp.DestinationType.SPREADSHEET, SpreadsheetApp.getActiveSpreadsheet().getId());
  } catch (e) {
    log_('warn', '回答先スプレッドシートの設定に失敗: ' + e);
  }

  return form.getPublishedUrl();
}

/* ========================================================================
   C. ホームページ向け API（JSONP）
   ======================================================================== */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var callback = p.callback || '';
  var action = p.action || 'notices';
  var result;

  try {
    if (action === 'notices') result = apiNotices_();
    else if (action === 'pageview') result = apiPageView_(p);
    else if (action === 'ranking') result = apiRanking_(Number(p.limit || 5));
    else if (action === 'react') result = apiReact_(p);
    else if (action === 'summary') result = apiReactionSummary_(p);
    else result = { ok: false, error: 'unknown action: ' + action };
  } catch (err) {
    result = { ok: false, error: String(err) };
  }

  var body = JSON.stringify(result);
  if (callback) {
    return ContentService.createTextOutput(callback + '(' + body + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/** 公開チェックが入っていて、掲載期間内のお知らせを返します */
function apiNotices_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ARTICLES);
  if (!sh || sh.getLastRow() < 2) return { ok: true, items: [], updatedAt: nowText_() };

  var values = sh.getRange(2, 1, sh.getLastRow() - 1, HEADERS.length).getValues();
  var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var items = [];

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (r[COL.PUBLISH - 1] !== true) continue;

    var start = dateText_(r[COL.START - 1]);
    var expire = dateText_(r[COL.EXPIRE - 1]);
    if (start && start > today) continue;
    if (expire && expire < today) continue;

    items.push({
      id: String(r[COL.ID - 1] || ('row' + (i + 2))),
      board: String(r[COL.BOARD - 1] || 'chonaikai'),
      category: String(r[COL.CATEGORY - 1] || 'お知らせ'),
      title: String(r[COL.TITLE - 1] || ''),
      body: String(r[COL.BODY - 1] || ''),
      start: start,
      expire: expire,
      eventLabel: String(r[COL.EVENT_LABEL - 1] || ''),
      linkUrl: String(r[COL.LINK - 1] || ''),
      formUrl: String(r[COL.FORM_URL - 1] || ''),
    });
  }

  items.sort(function (a, b) { return String(b.start).localeCompare(String(a.start)); });
  return { ok: true, updatedAt: nowText_(), items: items };
}

/** 動作確認用：メニューから実行すると公開中のお知らせを表示します */
function previewNotices() {
  var r = apiNotices_();
  SpreadsheetApp.getUi().alert('公開中のお知らせ ' + r.items.length + '件\n\n'
    + r.items.map(function (n) { return '・' + n.start + ' ' + n.title; }).join('\n'));
}

function apiPageView_(p) {
  var sh = ensureSheet_(SHEET_PAGEVIEWS, ['日時', '日付', '訪問者ID', 'パス', 'タイトル', '重複防止キー']);
  var day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var visitorId = String(p.visitorId || 'unknown');
  var page = normalizePath_(String(p.page || '/'));
  var key = day + '|' + visitorId + '|' + page;

  var values = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues() : [];
  var exists = false;
  for (var i = 0; i < values.length; i++) if (values[i][5] === key) { exists = true; break; }
  if (!exists) sh.appendRow([new Date(), day, visitorId, page, String(p.title || page), key]);

  // 訪問者数は「日付＋訪問者ID」のユニーク数で数える
  var todaySet = {}; var totalSet = {};
  for (var j = 0; j < values.length; j++) {
    totalSet[values[j][1] + '|' + values[j][2]] = 1;
    if (values[j][1] === day) todaySet[values[j][2]] = 1;
  }
  if (!exists) { totalSet[day + '|' + visitorId] = 1; todaySet[visitorId] = 1; }

  return { ok: true, today: Object.keys(todaySet).length, total: Object.keys(totalSet).length };
}

function apiRanking_(limit) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PAGEVIEWS);
  if (!sh || sh.getLastRow() < 2) return { ok: true, ranking: [] };
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
  var map = {};
  for (var i = 0; i < values.length; i++) {
    var page = values[i][3] || '/';
    if (!map[page]) map[page] = { page: page, title: values[i][4] || page, count: 0 };
    map[page].count++;
    if (values[i][4]) map[page].title = cleanTitle_(String(values[i][4]));
  }
  var arr = Object.keys(map).map(function (k) { return map[k]; })
    .sort(function (a, b) { return b.count - a.count; })
    .slice(0, limit || 5);
  return { ok: true, ranking: arr };
}

function apiReact_(p) {
  var articleId = String(p.articleId || '');
  var visitorId = String(p.visitorId || 'unknown');
  if (!articleId) return { ok: false, error: 'articleId required' };

  var sh = ensureSheet_(SHEET_REACTIONS, ['日時', '記事ID', '訪問者ID', '重複防止キー']);
  var key = articleId + '|' + visitorId;
  var values = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues() : [];
  var exists = false;
  var count = 0;
  for (var i = 0; i < values.length; i++) {
    if (values[i][3] === key) exists = true;
    if (values[i][1] === articleId) count++;
  }
  if (!exists) { sh.appendRow([new Date(), articleId, visitorId, key]); count++; }
  return { ok: true, count: count };
}

function apiReactionSummary_(p) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_REACTIONS);
  if (!sh || sh.getLastRow() < 2) return { ok: true, counts: {} };
  var wanted = String(p.articleIds || 'ALL');
  var filter = wanted === 'ALL' ? null : wanted.split(',');
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  var counts = {};
  for (var i = 0; i < values.length; i++) {
    var id = String(values[i][1]);
    if (filter && filter.indexOf(id) === -1) continue;
    counts[id] = (counts[id] || 0) + 1;
  }
  return { ok: true, counts: counts };
}

/* ---- 小物 ---- */

function nowText_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); }

function dateText_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var s = String(v).trim();
  var m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function normalizePath_(p) {
  var s = p.split('?')[0];
  if (s === '' || s === '/') return '/index.html';
  return s;
}

function cleanTitle_(t) { return t.split('｜')[0].split('|')[0].trim(); }
