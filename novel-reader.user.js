// ==UserScript==
// @name         小說連續閱讀器（8novel / gogowell）
// @namespace    local.novel-reader
// @version      1.2.1
// @homepageURL  https://github.com/morrisonye/novel-reader-userscript
// @updateURL    https://raw.githubusercontent.com/morrisonye/novel-reader-userscript/main/novel-reader.user.js
// @downloadURL  https://raw.githubusercontent.com/morrisonye/novel-reader-userscript/main/novel-reader.user.js
// @description  整章一次顯示、捲到底自動接下一章、去廣告、字級／配色、記住進度；8novel 書頁加「續讀」按鈕
// @match        https://go.gogowell.com/read/*
// @match        https://www.8novel.com/novelbooks/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const LOG = (...a) => console.log('[novel-reader]', ...a);
  const PREFETCH_PX = 2500;        // 距離底部多少 px 才載下一章（跟著閱讀節奏，不批次抓）
  const MIN_FETCH_GAP_MS = 1500;   // 兩次章節請求之間至少間隔
  const SAVE_DEBOUNCE_MS = 1000;   // 進度寫入的 debounce
  const STORE = 'novel-reader:v1';
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;  // 頁面本身的 window
  const READER_HOST = 'https://go.gogowell.com';

  // ---------- 偏好與進度（存在 Tampermonkey，兩個網域共用） ----------
  function loadPrefs() {
    try { return JSON.parse(GM_getValue(STORE, '{}')) || {}; } catch (_) { return {}; }
  }
  // 寫入前重讀一次再合併，避免多個分頁互相覆蓋
  function savePrefs(patch) {
    try {
      const cur = Object.assign({ books: {} }, loadPrefs());
      const next = Object.assign({}, cur, patch, { books: Object.assign({}, cur.books, patch.books || {}) });
      GM_setValue(STORE, JSON.stringify(next));
    } catch (e) { LOG('進度儲存失敗', e); }
  }

  // ---------- 8novel 書頁：放「續讀」按鈕（閱讀站直接開網址會被伺服器轉走，必須從這裡點進去） ----------
  if (location.hostname === 'www.8novel.com') {
    const m = location.pathname.match(/\/novelbooks\/(\d+)/);
    const books = loadPrefs().books || {};
    const p = m && books[m[1]];
    if (p && /^\d+$/.test(p.id)) {
      const a = document.createElement('a');
      a.href = `${READER_HOST}/read/${m[1]}/?${p.id}`;
      a.textContent = '續讀：' + (p.title || p.id);
      a.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;padding:10px 16px;' +
        'background:#3b2f1e;color:#f4ecd8;border-radius:24px;font-size:15px;text-decoration:none;' +
        'box-shadow:0 2px 8px rgba(0,0,0,.3);max-width:calc(100vw - 32px);overflow:hidden;' +
        'white-space:nowrap;text-overflow:ellipsis';
      document.body.appendChild(a);
    }
    return;
  }

  // ---------- 1. 從頁面全域變數找章節清單（變數名稱是混淆過的，用特徵掃） ----------
  function findLists() {
    let ids = null, titles = null;
    for (const k of Object.keys(W)) {
      let v;
      try { v = W[k]; } catch (_) { continue; }
      if (!Array.isArray(v) || v.length < 3 || typeof v[0] !== 'string') continue;
      const last = v[v.length - 1];
      if (!ids && /^\d+$/.test(v[0]) && /^\d+$/.test(v[v.length - 2]) &&
          typeof last === 'string' && last.length >= 50) ids = v;
      else if (!titles && /^第/.test(v[0])) titles = v;
    }
    if (!ids || !titles || titles.length !== ids.length - 1) return null;
    return { ids: ids.slice(0, -1), key: ids[ids.length - 1], titles };
  }

  function parseLoc() {
    const m = location.pathname.match(/\/read\/(\d+)\//);
    const q = (location.search.slice(1).match(/^\d+/) || [])[0];
    return { bookId: m && m[1], chapId: q };
  }

  const suffix = (key, id) => key.substr((Number(id) * 3) % 100, 5);
  const chapterUrl = (prefix, key, id) => prefix + id + suffix(key, id) + '.html';

  // ---------- 2. 抓整章並切段（取代原站每 100 行切一頁） ----------
  function toParagraphs(raw) {
    const html = raw.replace(/<br\s*\/?>/gi, '\n');
    const doc = new DOMParser().parseFromString(html, 'text/html');  // inert，不執行 script
    doc.querySelectorAll('script,style').forEach(n => n.remove());
    return doc.body.textContent.split('\n')
      .map(s => s.replace(/^[\s　 ]+|[\s　 ]+$/g, ''))
      .filter(s => s.length > 0);
  }

  async function fetchChapter(prefix, key, id) {
    const res = await fetch(chapterUrl(prefix, key, id), { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const raw = await res.text();
    if (raw.indexOf('<title>404.') >= 0) throw new Error('此章節不存在');
    const paras = toParagraphs(raw);
    if (paras.length === 0) throw new Error('內容是空的');
    return paras;
  }

  // ---------- 3. 推出內文網址前綴：優先用頁面自己發出的請求驗證公式 ----------
  async function resolvePrefix(lists, bookId, chapId) {
    const want = chapId + suffix(lists.key, chapId) + '.html';
    for (let t = 0; t < 50; t++) {
      const cands = W.performance.getEntriesByType('resource').map(r => {
        try { return new URL(r.name); } catch (_) { return null; }
      }).filter(u => u && u.origin === location.origin && /^\/txt\//.test(u.pathname) &&
        u.pathname.split('/').pop().startsWith(chapId));
      const hit = cands.find(u => u.pathname.split('/').pop() === want) || cands[0];
      if (hit) {
        const ok = hit.pathname.split('/').pop() === want;
        LOG('captured', hit.pathname, ok ? '公式驗證 OK' : '公式不符，不接手');
        return ok ? { prefix: hit.origin + hit.pathname.slice(0, hit.pathname.lastIndexOf('/') + 1) } : null;
      }
      await new Promise(r => setTimeout(r, 100));
    }
    // 沒抓到頁面請求（例如 resource timing 緩衝被廣告擠滿）：用預設路徑試抓本章，成功才接手
    const prefix = `${location.origin}/txt/4/${bookId}/`;
    try {
      const paras = await fetchChapter(prefix, lists.key, chapId);
      LOG('預設路徑驗證 OK');
      return { prefix, first: paras };
    } catch (e) {
      LOG('預設路徑驗證失敗，不接手', e.message);
      return null;
    }
  }

  // ---------- 4. 介面 ----------
  const CSS = `
  html, body { background: var(--nr-bg) !important; }
  body > *:not(#nr-root) { display: none !important; }
  #nr-root { --nr-fs: 20px; color: var(--nr-fg); background: var(--nr-bg);
    font-family: "PingFang TC","Noto Serif TC","Microsoft JhengHei",serif; min-height: 100vh; }
  #nr-root[data-theme=light] { --nr-bg:#fbfaf7; --nr-fg:#222; --nr-sub:#888; --nr-bar:#fff; --nr-line:#e6e2da; }
  #nr-root[data-theme=sepia] { --nr-bg:#f4ecd8; --nr-fg:#3b2f1e; --nr-sub:#8a7a5c; --nr-bar:#efe4c8; --nr-line:#ddcfae; }
  #nr-root[data-theme=dark]  { --nr-bg:#2b2926; --nr-fg:#bfb6a6; --nr-sub:#8c8476; --nr-bar:#33312d; --nr-line:#45423c; }
  #nr-bar { position: sticky; top: 0; z-index: 10; display: flex; gap: 6px; align-items: center;
    padding: 6px 12px; background: var(--nr-bar); border-bottom: 1px solid var(--nr-line); font-size: 14px; }
  #nr-bar .t { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; }
  #nr-bar button, #nr-bar select { font: inherit; color: var(--nr-fg); background: transparent;
    border: 1px solid var(--nr-line); border-radius: 6px; padding: 3px 8px; cursor: pointer; }
  #nr-bar select { max-width: 9em; }
  #nr-main { max-width: 760px; margin: 0 auto; padding: 8px 18px 40vh; }
  #nr-main section h2 { font-size: calc(var(--nr-fs) * 1.25); margin: 2.2em 0 1em; text-align: center; }
  #nr-main section p { font-size: var(--nr-fs); line-height: 1.9; margin: 0 0 .9em; text-indent: 2em;
    letter-spacing: .02em; text-align: justify; }
  #nr-status { text-align: center; color: var(--nr-sub); padding: 2em 0; font-size: 14px; }
  #nr-status button { font: inherit; color: var(--nr-fg); background: transparent;
    border: 1px solid var(--nr-line); border-radius: 6px; padding: 4px 12px; cursor: pointer; }
  @media (max-width: 520px) { #nr-main { padding: 8px 16px 40vh; } }
  `;

  const docTop = el => el.getBoundingClientRect().top + window.scrollY;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function main() {
    const { bookId, chapId } = parseLoc();
    const lists = findLists();
    if (!bookId || !chapId || !lists) { LOG('不是可辨識的章節頁，略過', { bookId, chapId, lists: !!lists }); return; }
    const startIdx = lists.ids.indexOf(chapId);
    if (startIdx < 0) { LOG('章節 ID 不在清單中', chapId); return; }

    const resolved = await resolvePrefix(lists, bookId, chapId);
    if (!resolved) return;  // 保留原頁面
    const prefix = resolved.prefix;
    let pending = resolved.first || null;  // 驗證時已抓到的本章內容，直接用

    const prefs = Object.assign({ fs: 20, theme: 'sepia', books: {} }, loadPrefs());
    const savedPos = prefs.books[bookId];

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'nr-root';
    root.dataset.theme = prefs.theme;
    root.style.setProperty('--nr-fs', prefs.fs + 'px');
    root.innerHTML = `
      <div id="nr-bar">
        <button data-a="prev" title="上一章（←）">‹</button>
        <span class="t"></span>
        <select title="章節目錄"></select>
        <button data-a="fs-" title="縮小字">A-</button>
        <button data-a="fs+" title="放大字">A+</button>
        <button data-a="theme" title="切換配色">◐</button>
        <button data-a="next" title="下一章（→）">›</button>
      </div>
      <div id="nr-main"></div>
      <div id="nr-status"></div>`;
    document.body.appendChild(root);

    const bar = root.querySelector('#nr-bar');
    const titleEl = bar.querySelector('.t');
    const sel = bar.querySelector('select');
    const main = root.querySelector('#nr-main');
    const status = root.querySelector('#nr-status');

    const frag = document.createDocumentFragment();
    lists.titles.forEach((t, i) => { const o = document.createElement('option'); o.value = i; o.textContent = t; frag.appendChild(o); });
    sel.appendChild(frag);

    let nextIdx = startIdx;     // 下一個要載入的章節
    let currentIdx = startIdx;  // 畫面上正在讀的章節
    let loading = false;
    let failed = false;         // 載入失敗後停止自動載入，只能按「重試」恢復
    let lastFetchAt = pending ? Date.now() : 0;  // fallback 驗證剛抓過本章，也算一次請求

    // ---- 進度儲存（debounce，離開頁面時立即寫） ----
    let saveTimer = null;
    let pendingPos = null;
    function flushSave() {
      clearTimeout(saveTimer); saveTimer = null;
      if (pendingPos) { savePrefs({ books: { [bookId]: pendingPos } }); pendingPos = null; }
    }
    function queueSave(pos) {
      pendingPos = pos;
      if (!saveTimer) saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
    window.addEventListener('pagehide', flushSave);

    function showError(idx, err) {
      status.textContent = '';
      const msg = document.createElement('div');
      msg.textContent = `${lists.titles[idx]} 載入失敗：${err.message}`;
      const retry = document.createElement('button');
      retry.textContent = '重試';
      retry.onclick = () => { failed = false; status.textContent = ''; appendNext(); };
      status.append(msg, retry);
    }

    async function appendNext() {
      if (loading || failed || nextIdx >= lists.ids.length) return;
      loading = true;
      const idx = nextIdx;
      status.textContent = `載入 ${lists.titles[idx]}…`;
      try {
        let paras = pending;
        pending = null;
        if (!paras) {
          const wait = lastFetchAt + MIN_FETCH_GAP_MS - Date.now();
          if (wait > 0) await sleep(wait);
          lastFetchAt = Date.now();
          paras = await fetchChapter(prefix, lists.key, lists.ids[idx]);
        }
        const sec = document.createElement('section');
        sec.dataset.idx = idx;
        const h = document.createElement('h2');
        h.textContent = lists.titles[idx];
        sec.appendChild(h);
        for (const s of paras) { const p = document.createElement('p'); p.textContent = s; sec.appendChild(p); }
        main.appendChild(sec);
        nextIdx = idx + 1;
        status.textContent = nextIdx >= lists.ids.length ? '— 全書完 —' : '';
      } catch (err) {
        failed = true;
        showError(idx, err);
      } finally {
        loading = false;
      }
      maybeLoadMore();
    }

    function maybeLoadMore() {
      if (failed || loading) return;
      const remain = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      if (remain < PREFETCH_PX) appendNext();
    }

    function jump(idx) {
      if (idx < 0 || idx >= lists.ids.length) return;
      const sec = main.querySelector(`section[data-idx="${idx}"]`);
      if (sec) { window.scrollTo(0, docTop(sec) - bar.offsetHeight); return; }
      flushSave();
      location.href = location.pathname + '?' + lists.ids[idx];  // 不在已載入範圍：從該章重新開始
    }

    // 方向鍵：攔掉原站的翻頁處理改成換章；帶修飾鍵（瀏覽器上一頁等）不攔
    window.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      e.stopImmediatePropagation(); e.preventDefault();  // 長按也攔下，不讓原站翻頁
      if (e.repeat) return;
      jump(currentIdx + (e.key === 'ArrowRight' ? 1 : -1));
    }, true);

    function updateCurrent() {
      const y = bar.offsetHeight + 4;
      let cur = null;
      for (const sec of main.children) {
        if (sec.getBoundingClientRect().top <= y) cur = sec; else break;
      }
      if (!cur) cur = main.firstElementChild;
      if (!cur) return;
      const idx = Number(cur.dataset.idx);
      const r = cur.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (y - r.top) / r.height));
      if (idx !== currentIdx || !titleEl.textContent) {
        currentIdx = idx;
        titleEl.textContent = lists.titles[idx];
        sel.value = idx;
        document.title = lists.titles[idx];
        history.replaceState(null, '', location.pathname + '?' + lists.ids[idx]);
      }
      queueSave({ id: lists.ids[idx], title: lists.titles[idx], ratio: Math.round(ratio * 1000) / 1000, at: Date.now() });
    }

    let ticking = false;
    window.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { ticking = false; updateCurrent(); maybeLoadMore(); });
    }, { passive: true });

    bar.addEventListener('click', e => {
      const a = e.target.dataset && e.target.dataset.a;
      if (!a) return;
      if (a === 'prev') jump(currentIdx - 1);
      else if (a === 'next') jump(currentIdx + 1);
      else if (a === 'fs-' || a === 'fs+') {
        prefs.fs = Math.min(32, Math.max(14, prefs.fs + (a === 'fs+' ? 2 : -2)));
        root.style.setProperty('--nr-fs', prefs.fs + 'px'); savePrefs({ fs: prefs.fs });
      } else if (a === 'theme') {
        const order = ['sepia', 'light', 'dark'];
        prefs.theme = order[(order.indexOf(prefs.theme) + 1) % order.length];
        root.dataset.theme = prefs.theme; savePrefs({ theme: prefs.theme });
      }
    });
    sel.addEventListener('change', () => jump(Number(sel.value)));

    // 第一章載入後，若是上次讀到的章節就回到上次位置
    await appendNext();
    const first = main.firstElementChild;
    if (savedPos && first && savedPos.id === chapId && savedPos.ratio > 0) {
      window.scrollTo(0, docTop(first) - bar.offsetHeight + savedPos.ratio * first.offsetHeight);
    } else {
      window.scrollTo(0, 0);
    }
    updateCurrent();
    maybeLoadMore();
    LOG('ready', { book: bookId, chapters: lists.ids.length, start: lists.titles[startIdx] });
  }

  main().catch(err => console.error('[novel-reader]', err));
})();
