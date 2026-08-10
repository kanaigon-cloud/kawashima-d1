/* ==========================================================================
   川島第一町内会ホームページ 共通スクリプト
   ページごとに必要な機能だけが自動で動きます（対象の要素が無ければ何もしません）。
   Apps Script の URL が未設定でも、サイトは正常に表示されます。
   ========================================================================== */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const pad = (n) => String(n).padStart(2, '0');
  const WD = ['日', '月', '火', '水', '木', '金', '土'];

  /** JST の「今」を Date で返す（端末の時計がずれていても日本時間で判定するため） */
  function nowJst() {
    const d = new Date();
    return new Date(d.getTime() + (d.getTimezoneOffset() * 60000) + (9 * 3600000));
  }
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  /** Apps Script は JSONP で呼びます（GitHub Pages から直接叩けるようにするため） */
  let jsonpSeq = 0;
  function jsonp(url, params, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const cb = `__site_cb_${Date.now()}_${jsonpSeq++}`;
      const script = document.createElement('script');
      const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeoutMs);
      function cleanup() {
        clearTimeout(timer);
        delete window[cb];
        script.remove();
      }
      window[cb] = (data) => { cleanup(); resolve(data); };
      const q = new URLSearchParams({ ...params, callback: cb, _: String(Date.now()) });
      script.src = `${url}${url.includes('?') ? '&' : '?'}${q}`;
      script.onerror = () => { cleanup(); reject(new Error('network')); };
      document.head.appendChild(script);
    });
  }

  /** ブラウザごとの匿名ID（個人を特定するものではありません） */
  function visitorId() {
    const KEY = 'kd1:visitorId';
    let v = localStorage.getItem(KEY);
    if (!v) {
      v = (crypto.randomUUID ? crypto.randomUUID() : `v${Date.now()}${Math.floor(Math.random() * 1e6)}`);
      localStorage.setItem(KEY, v);
    }
    return v;
  }

  let SITE = null;
  const api = () => (SITE && SITE.api && SITE.api.appsScriptUrl) || '';

  /* ==================================================================
     1. ナビゲーション / 上へ戻る / Service Worker
     ================================================================== */
  function initChrome() {
    const toggle = $('#navToggle');
    const nav = $('#siteNav');
    if (toggle && nav) {
      toggle.addEventListener('click', () => {
        const open = nav.classList.toggle('open');
        toggle.setAttribute('aria-expanded', String(open));
      });
    }

    const here = document.body.dataset.page || '';
    $$('[data-nav]').forEach((a) => {
      if (a.dataset.nav === here) a.setAttribute('aria-current', 'page');
    });

    const toTop = $('#toTop');
    if (toTop) {
      const sync = () => { toTop.hidden = window.scrollY < 500; };
      window.addEventListener('scroll', sync, { passive: true });
      toTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
      sync();
    }

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register(`./service-worker.js?v=${window.SITE_BUILD || ''}`, { updateViaCache: 'none' })
          .catch(() => { /* 失敗しても表示には影響しません */ });
      });
    }
  }

  /* ==================================================================
     2. 季節の配色 / 日替わりメッセージ / 季節の花
     ================================================================== */
  function initSeasonal() {
    const d = nowJst();
    const m = d.getMonth() + 1;
    const season = m <= 2 || m === 12 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'autumn';
    document.body.classList.add(`season-${season}`);

    const msgEl = $('#dailyMessage');
    if (msgEl && SITE && SITE.dailyMessages && SITE.dailyMessages.length) {
      const start = new Date(d.getFullYear(), 0, 0);
      const doy = Math.floor((d - start) / 86400000);
      msgEl.textContent = SITE.dailyMessages[doy % SITE.dailyMessages.length];
    }

    const flowerEl = $('#seasonalFlower');
    if (flowerEl && SITE && SITE.seasonalFlowers) {
      const f = SITE.seasonalFlowers.find((x) => x.month === m);
      if (f) flowerEl.textContent = `${m}月の花：${f.name}（花言葉：${f.words}）`;
    }

    const dateEl = $('#todayLabel');
    if (dateEl) dateEl.textContent = `${d.getFullYear()}年${m}月${d.getDate()}日（${WD[d.getDay()]}）`;
  }

  /* ==================================================================
     3. 天気（Open-Meteo・APIキー不要）
     ================================================================== */
  const WEATHER = {
    0: ['快晴', '☀️'], 1: ['晴れ', '🌤️'], 2: ['薄曇り', '⛅'], 3: ['くもり', '☁️'],
    45: ['霧', '🌫️'], 48: ['霧氷', '🌫️'], 51: ['霧雨', '🌦️'], 53: ['霧雨', '🌦️'], 55: ['霧雨', '🌦️'],
    61: ['小雨', '🌧️'], 63: ['雨', '🌧️'], 65: ['大雨', '🌧️'], 66: ['凍雨', '🌧️'], 67: ['凍雨', '🌧️'],
    71: ['小雪', '🌨️'], 73: ['雪', '🌨️'], 75: ['大雪', '❄️'], 77: ['細氷', '❄️'],
    80: ['にわか雨', '🌦️'], 81: ['にわか雨', '🌦️'], 82: ['激しい雨', '⛈️'],
    85: ['にわか雪', '🌨️'], 86: ['にわか雪', '🌨️'], 95: ['雷雨', '⛈️'], 96: ['雷雨', '⛈️'], 99: ['激しい雷雨', '⛈️'],
  };

  async function initWeather() {
    const box = $('#weatherTile');
    if (!box || !SITE) return;
    const { lat, lon, placeLabel } = SITE.geo || {};
    if (lat === undefined) return;
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
        + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max'
        + '&timezone=Asia%2FTokyo&forecast_days=1';
      const res = await fetch(url);
      if (!res.ok) throw new Error('weather');
      const j = await res.json();
      const code = j.current.weather_code;
      const [label, icon] = WEATHER[code] || ['—', '🌡️'];
      $('#weatherMain', box).textContent = `${icon} ${label}`;
      $('#weatherTemp', box).textContent = `${Math.round(j.current.temperature_2m)}℃`;
      $('#weatherSub', box).textContent =
        `${placeLabel || ''} 最高${Math.round(j.daily.temperature_2m_max[0])}℃ / 最低${Math.round(j.daily.temperature_2m_min[0])}℃`
        + ` ・ 降水確率 ${j.daily.precipitation_probability_max[0]}%`;
    } catch {
      $('#weatherSub', box).textContent = '天気情報を取得できませんでした。';
    }
  }

  /* ==================================================================
     4. ゴミ収集日（今日・明日・今週）
     ================================================================== */
  function nthWeekOfMonth(d) { return Math.floor((d.getDate() - 1) / 7) + 1; }

  function garbageFor(date) {
    if (!SITE || !SITE.garbage) return [];
    const wd = date.getDay();
    const nth = nthWeekOfMonth(date);
    return (SITE.garbage.schedule || []).filter((s) =>
      (s.weekdays || []).includes(wd) && (!s.weeks || s.weeks.includes(nth))
    );
  }

  function initGarbage() {
    const box = $('#garbageTile');
    if (!box || !SITE || !SITE.garbage) return;
    const today = nowJst();
    const tomorrow = new Date(today.getTime() + 86400000);

    const fmt = (items) => (items.length
      ? items.map((s) => `${s.icon || '🗑️'} ${s.type}`).join('、')
      : 'ありません');

    const t = garbageFor(today);
    $('#garbageToday').textContent = fmt(t);
    $('#garbageToday').classList.toggle('garbage-today', t.length > 0);
    $('#garbageTomorrow').textContent = fmt(garbageFor(tomorrow));

    const list = $('#garbageWeek');
    if (list) {
      list.innerHTML = '';
      for (let i = 0; i < 7; i++) {
        const d = new Date(today.getTime() + i * 86400000);
        const items = garbageFor(d);
        if (!items.length) continue;
        const li = document.createElement('li');
        const when = document.createElement('span');
        when.className = 'garbage-when';
        when.textContent = `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`;
        const what = document.createElement('span');
        what.textContent = fmt(items);
        li.append(when, what);
        list.appendChild(li);
      }
      if (!list.children.length) list.innerHTML = '<li class="muted">今週の収集はありません。</li>';
    }

    const areaEl = $('#garbageArea');
    if (areaEl) areaEl.textContent = SITE.garbage.areaLabel || '';
  }

  /* ==================================================================
     5. 訪問者カウンター / ページ別アクセス記録
     ================================================================== */
  async function initCounter() {
    if (!api()) return;
    const today = ymd(nowJst());
    const key = `kd1:pv:${today}:${location.pathname}`;
    const firstToday = !localStorage.getItem(key);
    if (firstToday) localStorage.setItem(key, '1');

    try {
      const r = await jsonp(api(), {
        action: 'pageview',
        visitorId: visitorId(),
        page: location.pathname,
        title: document.title,
        count: firstToday ? '1' : '0',
      });
      if (r && r.ok) {
        if ($('#visitorToday')) $('#visitorToday').textContent = `${r.today}人`;
        if ($('#visitorTotal')) $('#visitorTotal').textContent = `${r.total}人`;
      }
    } catch { /* 集計が取れなくても表示に影響しません */ }
  }

  async function initRanking() {
    const list = $('#pageRanking');
    if (!list || !api()) return;
    try {
      const r = await jsonp(api(), { action: 'ranking', limit: '5' });
      if (!r || !r.ok || !r.ranking || !r.ranking.length) throw new Error('empty');
      list.innerHTML = '';
      r.ranking.forEach((item, i) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `.${item.page.replace(/^.*\//, '/')}`.replace('//', '/');
        a.textContent = `${i + 1}. ${item.title || item.page}`;
        li.appendChild(a);
        list.appendChild(li);
      });
    } catch {
      list.innerHTML = '<li class="muted">集計を準備しています。</li>';
    }
  }

  /* ==================================================================
     6. 「確認しました」リアクション + サポーター称号
     ================================================================== */
  function reactionStage(count) {
    const stages = (SITE && SITE.reaction && SITE.reaction.stages) || [];
    let cur = stages[0] || { threshold: 0, label: '' };
    let next = null;
    for (const s of stages) {
      if (count >= s.threshold) cur = s;
      else { next = s; break; }
    }
    return { cur, next };
  }

  function updateStageBox() {
    const box = $('#supportStage');
    if (!box) return;
    const count = $$('.react-btn.done').length
      || Object.keys(localStorage).filter((k) => k.startsWith('kd1:react:')).length;
    const { cur, next } = reactionStage(count);
    $('#supportStageLabel').textContent = cur.label || '—';
    $('#supportStageCount').textContent = `${count}件`;
    const bar = $('#supportStageBar');
    if (bar) {
      const from = cur.threshold;
      const to = next ? next.threshold : cur.threshold || 1;
      const pct = next ? Math.min(100, Math.round(((count - from) / Math.max(1, to - from)) * 100)) : 100;
      bar.style.width = `${pct}%`;
    }
    const hint = $('#supportStageNext');
    if (hint) hint.textContent = next ? `あと${next.threshold - count}件で「${next.label}」` : '最高ランクに到達しています。ありがとうございます。';
  }

  function initReactions() {
    const posts = $$('.post[id]').filter((p) => !p.dataset.reactionReady);
    if (!posts.length) { updateStageBox(); return; }

    posts.forEach((post) => {
      post.dataset.reactionReady = '1';
      const actions = $('.post-actions', post);
      if (!actions) return;
      const id = post.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'react-btn';
      const done = localStorage.getItem(`kd1:react:${id}`) === '1';
      btn.textContent = done ? '✅ 確認済み' : '✔ 確認しました';
      if (done) { btn.classList.add('done'); btn.disabled = true; }

      const countEl = document.createElement('span');
      countEl.className = 'react-count';
      countEl.dataset.reactCount = id;

      btn.addEventListener('click', async () => {
        btn.disabled = true;
        localStorage.setItem(`kd1:react:${id}`, '1');
        btn.textContent = '✅ 確認済み';
        btn.classList.add('done');
        updateStageBox();
        if (!api()) return;
        try {
          const r = await jsonp(api(), { action: 'react', articleId: id, visitorId: visitorId() });
          if (r && r.ok && typeof r.count === 'number') countEl.textContent = `${r.count}人が確認`;
        } catch { /* 通信できなくてもローカルには記録済み */ }
      });

      actions.append(btn, countEl);
    });

    updateStageBox();

    if (api()) {
      jsonp(api(), { action: 'summary', articleIds: posts.map((p) => p.id).join(',') })
        .then((r) => {
          if (!r || !r.ok || !r.counts) return;
          Object.entries(r.counts).forEach(([id, c]) => {
            const el = document.querySelector(`[data-react-count="${CSS.escape(id)}"]`);
            if (el && c > 0) el.textContent = `${c}人が確認`;
          });
        })
        .catch(() => {});
    }
  }

  /* ==================================================================
     7. 音声読み上げ（ブラウザ標準・無料）
     ================================================================== */
  function initSpeech() {
    if (!('speechSynthesis' in window)) return;
    const targets = $$('[data-speak]').filter((t) => !t.dataset.speakReady);
    if (!targets.length) return;
    targets.forEach((t) => { t.dataset.speakReady = '1'; });

    let current = null;
    const stopAll = () => {
      speechSynthesis.cancel();
      $$('.speak-btn[aria-pressed="true"]').forEach((b) => {
        b.setAttribute('aria-pressed', 'false');
        b.textContent = '🔊 読み上げ';
      });
      current = null;
    };

    targets.forEach((target) => {
      const host = target.closest('.post, .card, article, section');
      const actions = host ? $('.post-actions', host) : null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'speak-btn';
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = '🔊 読み上げ';

      btn.addEventListener('click', () => {
        const isOn = btn.getAttribute('aria-pressed') === 'true';
        stopAll();
        if (isOn) return;
        const title = host ? (host.querySelector('h2, h3')?.textContent || '') : '';
        const text = `${title}。${target.textContent}`.replace(/\s+/g, ' ').trim();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'ja-JP';
        u.rate = 0.95;
        u.onend = stopAll;
        u.onerror = stopAll;
        current = u;
        btn.setAttribute('aria-pressed', 'true');
        btn.textContent = '⏹ 停止';
        speechSynthesis.speak(u);
      });

      if (actions) actions.prepend(btn);
      else target.parentElement?.insertBefore(btn, target);
    });

    window.addEventListener('pagehide', () => speechSynthesis.cancel());
  }

  /* ==================================================================
     8. 行事：カウントダウン / 過去行事の自動非表示 / カレンダー追加
     ================================================================== */
  function initEvents() {
    const today = ymd(nowJst());

    $$('.event[data-end]').forEach((el) => {
      if (el.dataset.end < today) el.classList.add('is-past');
    });

    $$('[data-countdown]').forEach((el) => {
      const start = el.dataset.countdown;
      const end = el.dataset.countdownEnd || start;
      const d0 = new Date(`${start}T00:00:00+09:00`);
      const d1 = new Date(`${end}T23:59:59+09:00`);
      const now = new Date();
      const numEl = $('[data-countdown-num]', el) || el;
      if (now > d1) numEl.textContent = '終了';
      else if (now >= d0) numEl.textContent = '本日開催中';
      else numEl.textContent = String(Math.ceil((d0 - now) / 86400000));
    });

    $$('[data-ics]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.ics;
        const title = btn.dataset.icsTitle || '行事';
        const start = (btn.dataset.icsStart || '').replace(/-/g, '');
        const endDate = new Date(`${btn.dataset.icsEnd || btn.dataset.icsStart}T00:00:00Z`);
        endDate.setUTCDate(endDate.getUTCDate() + 1);
        const end = `${endDate.getUTCFullYear()}${pad(endDate.getUTCMonth() + 1)}${pad(endDate.getUTCDate())}`;
        const ics = [
          'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//kawashima-d1//event//JA', 'BEGIN:VEVENT',
          `UID:${id}@kawashima-d1`, `DTSTAMP:${start}T000000Z`,
          `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`,
          `SUMMARY:${title}`, `LOCATION:${btn.dataset.icsPlace || ''}`,
          `DESCRIPTION:${(btn.dataset.icsBody || '').replace(/\n/g, '\\n')}`,
          'END:VEVENT', 'END:VCALENDAR',
        ].join('\r\n');
        const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${id}.ics`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
    });
  }

  /* ==================================================================
     9. スプレッドシートの速報お知らせ（任意）
        ビルド済みの静的なお知らせに加えて、まだサイトに焼かれていない
        最新の承認済みお知らせがあれば追記表示します。
     ================================================================== */
  async function initLiveNotices() {
    const host = $('#liveNotices');
    if (!host || !api()) return;
    try {
      const r = await jsonp(api(), { action: 'notices' });
      if (!r || !r.ok || !Array.isArray(r.items)) return;
      const known = new Set($$('.post[id]').map((p) => p.id));
      const fresh = r.items.filter((n) => n.id && !known.has(n.id));
      if (!fresh.length) return;
      host.hidden = false;
      const list = $('#liveNoticeList', host) || host;
      fresh.forEach((n) => {
        const art = document.createElement('article');
        art.className = 'post';
        art.id = n.id;
        art.dataset.board = n.board || 'chonaikai';
        const h = document.createElement('div');
        h.className = 'post-head';
        const tag = document.createElement('span');
        tag.className = 'tag new';
        tag.textContent = '新着';
        const title = document.createElement('h3');
        title.textContent = n.title;
        const date = document.createElement('span');
        date.className = 'post-date';
        date.textContent = n.start || '';
        h.append(tag, title, date);
        const body = document.createElement('p');
        body.className = 'post-body';
        body.dataset.speak = '';
        body.textContent = n.body || '';
        const actions = document.createElement('div');
        actions.className = 'post-actions';
        art.append(h, body, actions);
        list.appendChild(art);
      });
      initReactions();
      initSpeech();
    } catch { /* 速報が取れなくても静的なお知らせは表示されています */ }
  }

  /* ==================================================================
     起動
     ================================================================== */
  async function boot() {
    initChrome();
    initEvents();
    initSpeech();

    try {
      const res = await fetch(`./data/site.json?v=${window.SITE_BUILD || ''}`);
      SITE = await res.json();
    } catch {
      SITE = null;
    }

    initReactions();
    initSeasonal();
    initGarbage();
    initWeather();
    initCounter();
    initRanking();
    initLiveNotices();

    document.dispatchEvent(new CustomEvent('site:ready', { detail: { site: SITE } }));
  }

  window.SITE_API = { jsonp, visitorId, get data() { return SITE; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
