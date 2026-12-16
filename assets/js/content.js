/* GPSA STORE LEDGER Generator - floating panel (content script, isolated world) */
(() => {
  if (window.top !== window || document.getElementById('gpsa-ledger-root')) return;
  const VERSION = '1.5.0';
  const Core = window.LedgerCore, Xlsx = window.LedgerXlsx;

  // ---------- GraphQL (same documents the GIMIS app itself uses) ----------
  const LIST_OP = 'myShopStoreBinCardsPageable';
  const LIST_Q = `query myShopStoreBinCardsPageable($pageableParam: PageableParamInput, $itemGroupType: ItemGroupType) {
  myShopStoreBinCardsPageable(pageableParam: $pageableParam, itemGroupType: $itemGroupType) {
    content { id uuid active currentStock shopStoreUuid
      item { id uuid itemCode itemName unitOfMeasure description }
      itemGroup { groupCode groupName itemGroupType }
      shopStore { name administrativeArea { areaName } } }
    totalElements totalPages size last first number } }`;
  const TX_OP = 'binCardItemTransactionsMyShopByItemId';
  const TX_Q = `query binCardItemTransactionsMyShopByItemId($pageableParam: PageableParamInput, $transactionStatus: ItemTransactionStatus, $endDate: String, $startDate: String, $itemId: Long) {
  binCardItemTransactionsMyShopByItemId(pageableParam: $pageableParam, transactionStatus: $transactionStatus, endDate: $endDate, startDate: $startDate, itemId: $itemId) {
    content { id uuid createdAt binCard { id }
      dispatchNote { id dtcv { id referenceNumber } }
      item { id uuid description itemCode itemName }
      localPurchaseOrder { id } lpoItem { id } lpoItemReceived { id quantity unitPrice }
      quantity currentStock transactionStatus unitBuyPrice unitSalePrice active
      receiptVoucher { id uuid invoiceNo carrierNo receiptVoucherNo }
      issueNoteItem { id requisitionRequest { id trackingNumber } } attachmentUrl }
    totalElements totalPages size last first number } }`;

  // ----- other depots (admin / multi-depot view): same fields, plus the depot uuid -----
  const ALL_OP = 'allBinCardsPageable';
  // LEAN on purpose: no shopStore / administrativeArea join per row (that join made every page time out). Depot names come from the depot list.
  const ALL_Q = `query allBinCardsPageable($pageableParam: PageableParamInput) {
  allBinCardsPageable(pageableParam: $pageableParam) {
    content { id active currentStock shopStoreUuid
      item { id itemCode itemName unitOfMeasure }
      itemGroup { groupCode groupName } }
    totalElements totalPages size last first number } }`;
  const DEPOT_OP = 'shopStores';
  const DEPOT_Q = `query shopStores($pageableParam: PageableParamInput) {
  shopStores(pageableParam: $pageableParam) {
    content { id uuid active name administrativeArea { uuid } }
    totalElements totalPages size last first number } }`;
  const TXD_OP = 'binCardItemTransactionsByShopUuidAndItemId';
  const TXD_Q = TX_Q.replace('query binCardItemTransactionsMyShopByItemId(', 'query binCardItemTransactionsByShopUuidAndItemId($shopStoreUuid: String, ')
    .replace('binCardItemTransactionsMyShopByItemId(pageableParam', 'binCardItemTransactionsByShopUuidAndItemId(shopStoreUuid: $shopStoreUuid, pageableParam');

  const EXP_OP = 'exportIssueNoteItemsInShop';
  const EXP_Q = `query exportIssueNoteItemsInShop($exportDocType: ExportDocType, $endDate: LocalDate, $startDate: LocalDate) {
  exportIssueNoteItemsInShop(exportDocType: $exportDocType, endDate: $endDate, startDate: $startDate) { code data } }`;

  // ---------- bridge to the page (inject.js) ----------
  function bridge(type, payload) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const h = ev => {
        const d = ev.data;
        if (ev.source !== window || !d || d.__gpsaLedger !== 'res' || d.id !== id) return;
        window.removeEventListener('message', h); clearTimeout(t);
        d.error ? reject(new Error(d.error)) : resolve(d.result);
      };
      const t = setTimeout(() => { window.removeEventListener('message', h); reject(new Error('Timeout (no reply from page)')); }, 90000);
      window.addEventListener('message', h);
      window.postMessage({ __gpsaLedger: 'req', id, type, payload }, '*');
    });
  }
  let conn = { captured: false, templates: {} };
  const refreshConn = async () => { try { conn = await bridge('status'); } catch (e) {} return conn; };
  const call = async (op, query, variables, timeout) => {
    const json = await bridge('gql', { operationName: op, query, variables, timeout });
    if (json.errors && json.errors.length && !(json.data && json.data[op])) throw new Error(json.errors.map(e => e.message).join('; ').slice(0, 300));
    return json.data && json.data[op];
  };
  const dirCase = (tplDir, dir) => (tplDir && /^[a-z]+$/.test(tplDir) ? dir.toLowerCase() : dir.toUpperCase());

  /** fetch every page of a pageable query; tolerant to page-index vs offset semantics of "first" */
  async function pagedQuery(op, query, baseVars, size, defaultSort) {
    const tplP = ((conn.templates || {})[op] || {}).pageableParam || {};
    const variants = [
      { sortBy: typeof tplP.sortBy === 'string' && tplP.sortBy ? tplP.sortBy : defaultSort, sortDirection: dirCase(tplP.sortDirection, 'ASC') },
      {},
    ];
    let lastErr;
    for (const extra of variants) {
      try {
        let page = 0, mode = 'index'; const out = [], seen = new Set();
        for (let guard = 0; guard < 400; guard++) {
          const first = mode === 'index' ? page : page * size;
          const d = await call(op, query, { ...baseVars, pageableParam: { first, size, ...extra } });
          if (!d) throw new Error('Empty response for ' + op);
          if (page > 0 && mode === 'index' && d.number != null && d.number !== page) { mode = 'offset'; continue; }
          let added = 0;
          for (const c of d.content || []) { const k = c.id != null ? c.id : c.uuid; if (!seen.has(k)) { seen.add(k); out.push(c); added++; } }
          if (d.last || !(d.content || []).length || !added || (d.totalElements != null && out.length >= d.totalElements)) break;
          page++;
        }
        return out;
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const isBusy = e => /HTTP 50[234]|HTTP 408|HTTP 429|busy|timed out|Failed to fetch|NetworkError/i.test(String((e && e.message) || e));
  /** fast path: first page tells totalPages, the rest are fetched in parallel (5 at a time, each page retried).
   *  If the server answers 504 / times out, the page size is halved (size -> size/2 -> size/4) instead of hammering it.
   *  onFirst(rows) lets the UI show the first rows immediately while the remaining pages are still loading. */
  async function pagedFast(op, query, baseVars, size, defaultSort, onProg, onFirst) {
    const tplP = ((conn.templates || {})[op] || {}).pageableParam || {};
    const extra = { sortBy: typeof tplP.sortBy === 'string' && tplP.sortBy ? tplP.sortBy : defaultSort, sortDirection: dirCase(tplP.sortDirection, 'ASC') };
    const sizes = [size, Math.max(25, size >> 1), Math.max(25, size >> 2)].filter((v, i, a) => a.indexOf(v) === i);
    const attempt = async sz => {
      const at = pg => call(op, query, { ...baseVars, pageableParam: { first: pg, size: sz, ...extra } });
      const first = await at(0);
      if (!first) throw new Error('empty');
      const out = [], seen = new Set();
      const add = d => { for (const c of (d && d.content) || []) { const k = c.id != null ? c.id : c.uuid; if (!seen.has(k)) { seen.add(k); out.push(c); } } };
      add(first);
      if (onFirst) { try { onFirst(out.slice(), Number(first.totalElements) || 0); } catch (e) {} }
      const pages = Number(first.totalPages) || 1;
      if (first.last || pages <= 1 || !(first.content || []).length) return out;
      const queue = []; for (let i = 1; i < pages; i++) queue.push(i);
      const got = {}; let ok = true, done = 1;
      const atRetry = async pg => { let err; for (let k = 0; k < 3; k++) { try { return await at(pg); } catch (e) { err = e; if (!isBusy(e)) throw e; await sleep(300 * (k + 1)); } } throw err; };
      const worker = async () => {
        while (ok && queue.length) {
          const pg = queue.shift(); const d = await atRetry(pg);
          if (!d || (d.number != null && d.number !== pg)) { ok = false; return; }
          got[pg] = d; done++; if (onProg) onProg(done, pages);
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(5, pages - 1) }, worker)); } catch (e) { ok = false; queue.length = 0; throw e; }
      if (!ok) throw new Error('page index mismatch');
      for (let i = 1; i < pages; i++) add(got[i]);
      if (first.totalElements != null && out.length < first.totalElements) throw new Error('short result');
      return out;
    };
    let lastErr;
    for (const sz of sizes) {
      try { return await attempt(sz); }
      catch (e) {
        lastErr = e; lastDebug.fastPageFallback = String((e && e.message) || e);
        if (!isBusy(e)) return pagedQuery(op, query, baseVars, size, defaultSort);   // not a load problem: old safe sequential path
        await sleep(500);   // busy server: let it breathe, then retry with smaller pages
      }
    }
    throw lastErr;
  }

  // small IndexedDB key-value cache: item lists show instantly on the next opening and are refreshed in the background
  const kv = (() => {
    let p;
    const open = () => p || (p = new Promise((res, rej) => { const r = indexedDB.open('gpsa-store-ledger', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
    const run = (mode, f) => open().then(db => new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = f(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }));
    return { get: k => run('readonly', s => s.get(k)).catch(() => null), set: (k, v) => run('readwrite', s => s.put(v, k)).catch(() => {}) };
  })();

  // ---------- UI ----------
  const host = document.createElement('div');
  host.id = 'gpsa-ledger-root';
  host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483646;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
<style>
  *{box-sizing:border-box;font-family:Segoe UI,Roboto,Arial,sans-serif}
  /* floating icon (default state) */
  #tab{position:fixed;left:0;top:0;width:62px;height:62px;border-radius:14px;background:transparent;border:0;display:flex;align-items:center;justify-content:center;cursor:grab;box-shadow:0 3px 12px #0006;user-select:none;-webkit-user-select:none;touch-action:none;overflow:hidden;padding:0}
  #tab img{width:100%;height:100%;object-fit:cover;border-radius:14px;pointer-events:none;-webkit-user-drag:none}
  #tab.drag{cursor:grabbing;box-shadow:0 8px 20px #0008}
  /* window */
  #panel{display:none;position:fixed;flex-direction:column;background:linear-gradient(to bottom right,#e9f6ea 0 40%,#fff6d6 40% 44%,#e6e6e6 44% 56%,#fff6d6 56% 60%,#e8f5ff 60% 100%);border:2px solid #0b5d1e;border-radius:10px;box-shadow:0 4px 14px #0005;contain:layout paint;color:#111;min-width:0}
  .open #panel{display:flex}.open #tab{display:none}
  #panel.max{left:0!important;top:0!important;width:100vw!important;height:100vh!important;height:100dvh!important;border:0;border-radius:0;box-shadow:none}
  #hdr{flex:0 0 auto;background:#0b5d1e;color:#ffd800;padding:6px 8px 6px 12px;font-weight:700;font-size:14px;display:flex;justify-content:space-between;align-items:center;border-radius:8px 8px 0 0;cursor:move;user-select:none;-webkit-user-select:none;touch-action:none}
  .max #hdr{cursor:default;border-radius:0;padding-top:calc(6px + env(safe-area-inset-top,0px))}
  #hdr .ttl{display:flex;align-items:center;gap:12px;padding-left:10px}
  #hdr .ttl img{width:30px;height:30px;border-radius:7px;pointer-events:none;-webkit-user-drag:none;flex:0 0 auto}
  #hdr .btns{display:flex;gap:2px}
  .wb{background:none;border:0;color:#fff;width:36px;height:32px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;padding:0}
  .wb:hover{background:#ffffff2e}
  .wb svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:2}
  .body{flex:1 1 auto;min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;align-items:center;gap:9px}
  .body>*{width:100%;max-width:720px}
  label{font-size:12px;font-weight:600;color:#333;display:block;margin-bottom:3px}
  #wrap{--ctl:38px}#panel.max{--ctl:46px}
  select,input[type=date],input[type=text]{box-sizing:border-box;display:block;width:100%;min-width:0;max-width:100%;height:var(--ctl);margin:0;padding:0 9px;border:1px solid #9aa;border-radius:6px;font-size:13px;line-height:normal;background:#fff;color:#111}
  input[type=date]{padding-right:6px}
  .cb{position:relative}
  .cb.open{z-index:30}
  .cb>input.main{padding-right:28px;cursor:pointer;text-overflow:ellipsis;background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23555' stroke-width='2'/%3E%3C/svg%3E") no-repeat right 8px center}
  .cb>input.main:not([readonly]){cursor:text}
  .cb .list{display:none;position:absolute;left:0;right:0;top:100%;margin-top:2px;max-height:min(280px,45vh);overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;background:#fff;border:1px solid #0b5d1e;border-radius:6px;box-shadow:0 4px 12px #0004;z-index:20}
  .cb.open .list{display:block}
  .cb .lhead{position:sticky;top:0;z-index:1;background:#fff;padding:6px;border-bottom:1px solid #cdd}
  .cb .ri{padding:7px 9px;font-size:12px;cursor:pointer;border-bottom:1px solid #eef;overflow-wrap:anywhere}
  .cb .ri:hover,.cb .ri.hl{background:#e3f1e6}
  .cb .ri.sel{font-weight:700;color:#0b5d1e}
  .cb .ri.none{color:#888;cursor:default;background:#fff}
  .chips{display:flex;gap:5px;flex-wrap:wrap}
  .chip{border:1px solid #0b5d1e;border-radius:14px;padding:3px 10px;font-size:12px;cursor:pointer;background:#fff;color:#0b5d1e;user-select:none}
  .chip.on{background:#0b5d1e;color:#fff}
  .row{display:flex;gap:8px}.row>div{flex:1 1 0;min-width:0}
  .body>*{min-width:0}
  button.act{padding:9px;border:0;border-radius:6px;font-weight:700;font-size:13px;cursor:pointer}
  #gen{background:#0b5d1e;color:#fff}
  button:disabled{opacity:.55;cursor:wait}
  #status{font-size:12px;font-weight:600;color:#0b5d1e}
  #msg{font-size:12px;line-height:1.45;white-space:pre-wrap;border-radius:6px;padding:0}
  #msg.ok{background:#e6f6ea;color:#0a4a1a;padding:8px}#msg.err{background:#fdeaea;color:#8a1111;padding:8px}#msg.warn{background:#fff6dc;color:#6b4e00;padding:8px}#msg.info{background:#eef3fb;color:#123;padding:8px}
  #brand{text-align:center;font-size:9px;font-weight:400;letter-spacing:.8px;color:rgba(11,93,30,.38);padding:8px 0 0;user-select:none;pointer-events:none}
  .max #brand{font-size:10px}
  #reload{background:none;border:0;color:rgba(80,100,120,.55);font-size:11px;text-decoration:underline;cursor:pointer;padding:4px 0;text-align:center}
  /* full-screen: use the space, bigger controls */
  .max .body{padding:26px 20px;gap:16px}
  .max .body>*{max-width:1000px}
  .max label{font-size:15px;margin-bottom:6px}
  .max select,.max input[type=date],.max input[type=text]{padding:0 14px;font-size:16px;border-radius:8px}
  .max input[type=date]{padding-right:8px}
  .max .cb .ri{padding:12px;font-size:15px}
  .max .chips{gap:10px}.max .chip{padding:7px 18px;font-size:15px;border-radius:20px}
  .max .row{gap:16px}
  .max button.act{padding:15px;font-size:16px;border-radius:8px}
  .max #status{font-size:15px}
  .max #msg{font-size:15px}.max #msg.ok,.max #msg.err,.max #msg.warn,.max #msg.info{padding:14px}
  .max #reload{font-size:14px}
  /* resize handles (hidden when full screen) */
  .h{position:absolute;z-index:5;touch-action:none}
  .max .h{display:none}
  .h.n{top:-5px;left:14px;right:14px;height:10px;cursor:ns-resize}
  .h.s{bottom:-5px;left:14px;right:14px;height:10px;cursor:ns-resize}
  .h.e{right:-5px;top:14px;bottom:14px;width:10px;cursor:ew-resize}
  .h.w{left:-5px;top:14px;bottom:14px;width:10px;cursor:ew-resize}
  .h.ne{top:-6px;right:-6px;width:22px;height:22px;cursor:nesw-resize}
  .h.nw{top:-6px;left:-6px;width:22px;height:22px;cursor:nwse-resize}
  .h.sw{bottom:-6px;left:-6px;width:22px;height:22px;cursor:nesw-resize}
  .h.se{bottom:0;right:0;width:20px;height:20px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 52%,#0b5d1e99 52%,#0b5d1e99 60%,transparent 60%,transparent 72%,#0b5d1e99 72%,#0b5d1e99 80%,transparent 80%)}
  @media (pointer:coarse){
    .h.n,.h.s{height:22px}.h.n{top:-11px}.h.s{bottom:-11px}
    .h.e,.h.w{width:22px}.h.e{right:-11px}.h.w{left:-11px}
    .h.ne,.h.nw,.h.sw{width:34px;height:34px}.h.ne{top:-12px;right:-12px}.h.nw{top:-12px;left:-12px}.h.sw{bottom:-12px;left:-12px}
    .h.se{width:34px;height:34px}
    .wb{width:42px;height:38px}
    #wrap{--ctl:42px}#panel.max{--ctl:48px}
    select,input[type=date],input[type=text]{font-size:16px}
  }
</style>
<div id="wrap">
  <div id="tab" title="GPSA STORE LEDGER (click to open, drag to move)"><img id="tabimg" alt="GPSA STORE LEDGER" draggable="false"></div>
  <div id="panel">
    <div id="hdr"><span class="ttl"><img id="hdrimg" alt="" draggable="false"><span>GPSA &bull; STORE LEDGER Generator</span></span>
      <div class="btns">
        <button class="wb" id="min" title="Minimize to icon"><svg viewBox="0 0 14 14"><path d="M2 11h10"/></svg></button>
        <button class="wb" id="max" title="Full screen"></button>
      </div>
    </div>
    <div class="body">
      <div id="status">Not connected yet</div>
      <div><label>Depot</label><div id="depot"></div></div>
      <div><label>Category (all item types in GIMIS)</label><div id="cat"></div></div>
      <div><label>Item (from GIMIS Depot Bin Card)</label><div id="item"></div></div>
      <div><label>Report type</label><div class="chips" id="rchips"><span class="chip on" data-r="detail">Every transaction</span><span class="chip" data-r="day">Day</span><span class="chip" data-r="month">Month</span><span class="chip" data-r="year">Year</span></div></div>
      <div><label>VOUCHER NO column for ISSUE rows</label><div class="chips" id="tokchips"><span class="chip on" data-t="tok">Tokens</span><span class="chip" data-t="rq">Voucher numbers</span><span class="chip" data-t="none">Empty</span></div></div>
      <div><label>VALUE column price (per litre)</label><div class="chips" id="pchips"><span class="chip on" data-p="buy">Buying price</span><span class="chip" data-p="sale">Selling price</span></div></div>
      <div class="row" id="yrow" style="display:none"><div><label>From year</label><select id="yfrom"></select></div><div><label>To year</label><select id="yto"></select></div></div>
      <div class="row" id="drow"><div><label>From</label><input type="date" id="from"></div><div><label>To</label><input type="date" id="to"></div></div>
      <button class="act" id="gen">Generate STORE LEDGER (Excel)</button>
      <div id="msg"></div>
      <div id="brand">Powered By e-LAPS</div>
      <button id="reload">Reload items</button>
    </div>
    <div class="h n" data-d="n"></div><div class="h s" data-d="s"></div><div class="h e" data-d="e"></div><div class="h w" data-d="w"></div>
    <div class="h ne" data-d="ne"></div><div class="h nw" data-d="nw"></div><div class="h sw" data-d="sw"></div><div class="h se" data-d="se"></div>
  </div>
</div>`;
  document.documentElement.appendChild(host);
  const $ = id => root.getElementById(id);
  const wrap = $('wrap');

  /**
   * Searchable drop-down (no <select>, no thousands of <option> nodes: only the first rows are drawn, the rest is found by typing).
   * - the choice is made on `click` (the LAST event of a tap) and the list closes only then, so the finger can never "fall through" onto the box underneath;
   * - a tap anywhere outside the open list closes it (the list never stays on top of the dates / buttons);
   * - phones/tablets: no keyboard pops up on the first tap; the search box sits at the top of the list.
   */
  const TOUCH = !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
  let openCombo = null;
  document.addEventListener('pointerdown', e => { if (openCombo && !e.composedPath().includes(openCombo.box)) openCombo.close(); }, true);

  function combo(box, placeholder) {
    const MAXROWS = 100;
    box.classList.add('cb');
    const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'main'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.placeholder = placeholder || 'Select...';
    inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('autocorrect', 'off');
    if (TOUCH) { inp.readOnly = true; inp.setAttribute('inputmode', 'none'); }
    const list = document.createElement('div'); list.className = 'list';
    const head = document.createElement('div'); head.className = 'lhead';
    const qi = document.createElement('input'); qi.type = 'text'; qi.autocomplete = 'off'; qi.spellcheck = false; qi.placeholder = 'Type to search...';
    qi.setAttribute('autocapitalize', 'off'); qi.setAttribute('autocorrect', 'off');
    head.appendChild(qi);
    const rows = document.createElement('div');
    list.append(head, rows); box.append(inp, list);

    let opts = [], val = '', shown = [], hi = 0, isOpen = false, curQ = '';
    const c = { box, onchange: null };
    const labelOf = v => { const o = opts.find(x => x.v === v); return o ? o.t : ''; };
    const sync = () => { inp.value = labelOf(val); };
    const paint = () => {
      rows.textContent = '';
      const frag = document.createDocumentFragment();
      const note = t => { const d = document.createElement('div'); d.className = 'ri none'; d.textContent = t; frag.appendChild(d); };
      if (!shown.length) note('No match');
      const n = Math.min(shown.length, MAXROWS);
      for (let k = 0; k < n; k++) {
        const d = document.createElement('div'); d.className = 'ri' + (k === hi ? ' hl' : '') + (shown[k].v === val ? ' sel' : '');
        d.textContent = shown[k].t; d.dataset.i = String(k); frag.appendChild(d);
      }
      if (shown.length > n) note('... ' + (shown.length - n) + ' more - type to narrow the list');
      rows.appendChild(frag);
    };
    const filter = q => {
      curQ = q;
      const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      shown = words.length ? opts.filter(o => words.every(w => o.s.includes(w))) : opts;
      hi = 0; paint();
    };
    const keepHi = () => {
      const h = rows.querySelector('.hl'); if (!h) return;
      const top = h.offsetTop, bot = top + h.offsetHeight, hh = TOUCH ? head.offsetHeight : 0;
      if (top < list.scrollTop + hh) list.scrollTop = Math.max(0, top - hh); else if (bot > list.scrollTop + list.clientHeight) list.scrollTop = bot - list.clientHeight;
    };
    const open = () => {
      if (isOpen) return;
      if (openCombo && openCombo !== c) openCombo.close();
      isOpen = true; openCombo = c; box.classList.add('open');
      head.style.display = TOUCH && opts.length > 8 ? '' : 'none';
      qi.value = ''; if (!TOUCH) inp.select();
      filter('');
      const sel = rows.querySelector('.sel'); if (sel) list.scrollTop = Math.max(0, sel.offsetTop - 90); else list.scrollTop = 0;
    };
    const close = () => {
      if (!isOpen) return;
      isOpen = false; if (openCombo === c) openCombo = null;
      box.classList.remove('open'); qi.blur(); sync();
    };
    const pick = o => { val = o.v; close(); inp.blur(); if (c.onchange) c.onchange(val); };

    // choose on click (never on mousedown/touchstart); keep the focus where it is so nothing blurs/closes early
    list.addEventListener('mousedown', e => { if (e.target !== qi) e.preventDefault(); });
    rows.addEventListener('click', e => { const d = e.target.closest('.ri[data-i]'); if (d && shown[+d.dataset.i]) pick(shown[+d.dataset.i]); });
    inp.addEventListener('click', () => { if (TOUCH && isOpen) close(); else open(); });
    inp.addEventListener('focus', () => { if (!TOUCH) open(); });
    inp.addEventListener('input', () => { if (!TOUCH) { open(); filter(inp.value); } });
    qi.addEventListener('input', () => filter(qi.value));
    inp.addEventListener('blur', () => { if (!TOUCH) setTimeout(() => { if (isOpen && root.activeElement !== inp) close(); }, 150); });
    const keys = e => {
      if (e.key === 'ArrowDown') { hi = Math.max(0, Math.min(Math.min(shown.length, MAXROWS) - 1, hi + 1)); paint(); keepHi(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); paint(); keepHi(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (shown[hi]) pick(shown[hi]); e.preventDefault(); }
      else if (e.key === 'Escape') { close(); inp.blur(); }
    };
    inp.addEventListener('keydown', keys); qi.addEventListener('keydown', keys);

    c.set = arr => {
      opts = arr.map(o => ({ v: o.v, t: o.t, s: o.t.toLowerCase() })); shown = opts;
      if (!opts.some(o => o.v === val)) val = '';
      if (isOpen) filter(curQ); else sync();
    };
    c.close = close;
    c.count = () => opts.length;
    Object.defineProperty(c, 'value', { get: () => val, set: v => { val = v; if (!isOpen) sync(); } });
    return c;
  }
  const cDepot = combo($('depot'), 'Select depot'), cCat = combo($('cat'), 'Select category'), cItem = combo($('item'), 'Select item');
  cDepot.set([{ v: '', t: 'My depot (default)' }]); cCat.set([{ v: '', t: 'All categories' }]); cItem.set([{ v: '', t: '- load items first -' }]);

  let items = [], cat = '', query = '', lastDebug = {}, loadedOnce = false;
  const say = (text, cls) => { const m = $('msg'); m.textContent = text; m.className = cls || ''; };
  const setStatus = t => { $('status').textContent = t; };
  const busy = b => { $('gen').disabled = b; };

  const today = Core.localParts(Date.now()).ymd;
  $('to').value = today; $('from').value = today.slice(0, 8) + '01';

  // ---------- floating icon + resizable window ----------
  const panel = $('panel'), hdr = $('hdr'), tab = $('tab');
  const LOGO_FALLBACK = window.GPSA_LEDGER_LOGO_B64 || '';
  for (const im of [$('tabimg'), $('hdrimg')]) { let u = ''; try { u = chrome.runtime.getURL('icons/icon128.png'); } catch (e) {} im.onerror = () => { im.onerror = null; im.src = LOGO_FALLBACK; }; im.src = u || LOGO_FALLBACK; }
  const ICON = 62, MIN_W = 300, MIN_H = 330;
  const vw = () => window.innerWidth, vh = () => window.innerHeight;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const cap = (el, id) => { try { el.setPointerCapture(id); } catch (e) {} };
  let maxed = false;  // opens as a window at the top-right corner
  const TOPRIGHT = () => ({ x: Math.max(0, vw() - 410), y: 10, w: 400, h: Math.min(620, Math.max(330, vh() - 20)) });
  let rect = TOPRIGHT();
  try { const r = JSON.parse(localStorage.getItem('gpsa-ledger-rect') || 'null'); if (r && Number.isFinite(r.w) && Number.isFinite(r.h)) { rect.w = r.w; rect.h = r.h; rect.x = Math.max(0, vw() - rect.w - 10); rect.y = 10; } } catch (e) {}
  const saveRect = () => { try { localStorage.setItem('gpsa-ledger-rect', JSON.stringify(rect)); } catch (e) {} };
  const SVG_MAX = '<svg viewBox="0 0 14 14"><rect x="2" y="2" width="10" height="10"/></svg>';
  const SVG_RESTORE = '<svg viewBox="0 0 14 14"><rect x="2" y="4.5" width="7.5" height="7.5"/><path d="M4.5 4.5V2h7.5v7.5H9.5"/></svg>';
  function fitRect() {
    const mw = Math.min(MIN_W, vw()), mh = Math.min(MIN_H, vh());
    rect.w = clamp(rect.w, mw, vw()); rect.h = clamp(rect.h, mh, vh());
    rect.x = clamp(rect.x, 0, vw() - rect.w); rect.y = clamp(rect.y, 0, vh() - rect.h);
  }
  function paintWin() {
    panel.classList.toggle('max', maxed);
    if (maxed) { panel.style.left = panel.style.top = panel.style.width = panel.style.height = ''; }
    else { fitRect(); panel.style.left = rect.x + 'px'; panel.style.top = rect.y + 'px'; panel.style.width = rect.w + 'px'; panel.style.height = rect.h + 'px'; }
    $('max').innerHTML = maxed ? SVG_RESTORE : SVG_MAX;
    $('max').title = maxed ? 'Restore (resizable window)' : 'Full screen';
  }
  const toggleMax = () => { maxed = !maxed; paintWin(); };
  const setOpen = o => {
    wrap.classList.toggle('open', o);
    if (o) { maxed = !!window.__BINCARD_APP__ || vw() < 700; rect.x = Math.max(0, vw() - rect.w - 10); rect.y = 10; paintWin(); }
    if (o && !loadedOnce) { loadedOnce = true; setTimeout(loadItems, 30); }
  };
  $('min').onclick = () => setOpen(false);
  $('max').onclick = toggleMax;
  hdr.addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleMax(); });

  // move the window by its title bar (only when it is not full screen)
  hdr.addEventListener('pointerdown', e => {
    if (maxed || e.button > 0 || e.target.closest('button')) return;
    const sx = e.clientX, sy = e.clientY, ox = rect.x, oy = rect.y;
    cap(hdr, e.pointerId);
    const mv = ev => { rect.x = ox + ev.clientX - sx; rect.y = oy + ev.clientY - sy; paintWin(); };
    const up = () => { hdr.removeEventListener('pointermove', mv); hdr.removeEventListener('pointerup', up); hdr.removeEventListener('pointercancel', up); saveRect(); };
    hdr.addEventListener('pointermove', mv); hdr.addEventListener('pointerup', up); hdr.addEventListener('pointercancel', up);
  });

  // resize from any edge or corner, any size from small up to full screen
  root.querySelectorAll('.h').forEach(handle => handle.addEventListener('pointerdown', e => {
    if (maxed || e.button > 0) return;
    e.preventDefault(); e.stopPropagation();
    const dir = handle.dataset.d, s = { x: rect.x, y: rect.y, w: rect.w, h: rect.h }, sx = e.clientX, sy = e.clientY;
    const mw = Math.min(MIN_W, vw()), mh = Math.min(MIN_H, vh());
    cap(handle, e.pointerId);
    const mv = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      let x = s.x, y = s.y, w = s.w, hh = s.h;
      if (dir.includes('e')) w = clamp(s.w + dx, mw, vw() - s.x);
      if (dir.includes('s')) hh = clamp(s.h + dy, mh, vh() - s.y);
      if (dir.includes('w')) { const r = s.x + s.w; w = clamp(s.w - dx, mw, r); x = r - w; }
      if (dir.includes('n')) { const b = s.y + s.h; hh = clamp(s.h - dy, mh, b); y = b - hh; }
      rect = { x, y, w, h: hh }; paintWin();
    };
    const up = () => { handle.removeEventListener('pointermove', mv); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); saveRect(); };
    handle.addEventListener('pointermove', mv); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  }));

  // floating icon: click = open, drag = move (snaps to the nearest side)
  let ipos = { x: vw() - ICON - 10, y: 10 };
  try { const r = JSON.parse(localStorage.getItem('gpsa-ledger-icon2') || 'null'); if (r && Number.isFinite(r.x) && Number.isFinite(r.y)) ipos = r; } catch (e) {}
  const placeIcon = () => { ipos.x = clamp(ipos.x, 0, Math.max(0, vw() - ICON)); ipos.y = clamp(ipos.y, 0, Math.max(0, vh() - ICON)); tab.style.left = ipos.x + 'px'; tab.style.top = ipos.y + 'px'; };
  tab.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    const sx = e.clientX, sy = e.clientY, ox = ipos.x, oy = ipos.y; let moved = false;
    cap(tab, e.pointerId);
    const mv = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true; tab.classList.add('drag'); ipos.x = ox + dx; ipos.y = oy + dy; placeIcon();
    };
    const up = ev => {
      tab.removeEventListener('pointermove', mv); tab.removeEventListener('pointerup', up); tab.removeEventListener('pointercancel', up);
      tab.classList.remove('drag');
      if (moved) { ipos.x = ipos.x + ICON / 2 < vw() / 2 ? 8 : vw() - ICON - 8; placeIcon(); try { localStorage.setItem('gpsa-ledger-icon2', JSON.stringify(ipos)); } catch (e2) {} }
      else if (ev.type === 'pointerup') setOpen(true);
    };
    tab.addEventListener('pointermove', mv); tab.addEventListener('pointerup', up); tab.addEventListener('pointercancel', up);
  });
  window.addEventListener('resize', () => { placeIcon(); const ae = root.activeElement; if (!maxed && !(ae && ae.tagName === 'INPUT')) paintWin(); });
  placeIcon(); paintWin();

  const kindOf = it => { const n = (it.name + ' ' + (it.group || '')).toLowerCase(); return /diesel|\bago\b/.test(n) ? 'diesel' : /petrol|\bpms\b|gasoline|unleaded/.test(n) ? 'petrol' : 'other'; };
  /** Fills Category + Item. The item the user chose is kept only while it is still in the list; it is NEVER replaced by another one (the box shows "Select item" instead). */
  function renderItems() {
    const prevItem = cItem.value;
    const counts = new Map();
    for (const i of items) { const g = i.group || 'Uncategorised'; counts.set(g, (counts.get(g) || 0) + 1); }
    if (items.length && cat && !counts.has(cat)) cat = '';   // category does not exist in this depot -> All
    const catOpts = [{ v: '', t: 'All categories (' + items.length + ')' }, ...[...counts.keys()].sort().map(g => ({ v: g, t: g + ' (' + counts.get(g) + ')' }))];
    if (!items.length && cat) catOpts.push({ v: cat, t: cat });   // items still loading: keep showing the category the user chose
    cCat.set(catOpts);
    cCat.value = cat && (counts.has(cat) || !items.length) ? cat : '';   // while items are still loading, `cat` is remembered and re-applied
    const shown = cat ? items.filter(i => (i.group || 'Uncategorised') === cat) : items;
    const first = { v: '', t: shown.length ? '- Select item (' + shown.length + ') -' : (items.length ? '- no item matches -' : '- load items first -') };
    cItem.set([first, ...shown.map(i => ({ v: String(i.binCardId), t: `${i.name} (${i.code}) ${i.stock !== '' && i.stock != null ? ' - stock ' + i.stock + (i.unit ? ' ' + i.unit : '') : ''}` }))]);
    cItem.value = prevItem && shown.some(i => String(i.binCardId) === prevItem) ? prevItem : '';
  }
  let vmode = 'tok';   // tok = token from GIMIS report | rq = voucher no (RQ...) from the transactions | none = empty
  try { const v = localStorage.getItem('gpsa-ledger-vmode'); if (v === 'tok' || v === 'rq' || v === 'none') vmode = v; else if (localStorage.getItem('gpsa-ledger-tokens') === '0') vmode = 'none'; } catch (e) {}
  const paintTok = () => root.querySelectorAll('#tokchips .chip').forEach(x => x.classList.toggle('on', x.dataset.t === vmode));
  paintTok();
  let pmode = 'buy';   // buy = unitBuyPrice (cost) | sale = unitSalePrice - price per litre used to value every BALANCE row
  try { const v = localStorage.getItem('gpsa-ledger-pmode'); if (v === 'buy' || v === 'sale') pmode = v; } catch (e) {}
  const paintP = () => root.querySelectorAll('#pchips .chip').forEach(x => x.classList.toggle('on', x.dataset.p === pmode));
  paintP();
  $('pchips').onclick = e => { const c = e.target.closest('.chip'); if (!c) return; pmode = c.dataset.p; try { localStorage.setItem('gpsa-ledger-pmode', pmode); } catch (e2) {} paintP(); };
  $('tokchips').onclick = e => { const c = e.target.closest('.chip'); if (!c) return; vmode = c.dataset.t; try { localStorage.setItem('gpsa-ledger-vmode', vmode); } catch (e2) {} paintTok(); };
  const RTYPES = ['detail', 'day', 'month', 'year'];
  let rmode = 'detail';   // detail = every transaction | day / month / year = one total row per period
  try { const v = localStorage.getItem('gpsa-ledger-rmode'); if (RTYPES.includes(v)) rmode = v; } catch (e) {}
  // Year report: whole years only (1 Jan - 31 Dec); the current, unfinished year runs up to today
  const curYear = Number(today.slice(0, 4));
  for (const id of ['yfrom', 'yto']) { for (let y = curYear; y >= 2000; y--) $(id).add(new Option(String(y), String(y))); $(id).value = String(curYear); }
  const paintR = () => {
    root.querySelectorAll('#rchips .chip').forEach(x => x.classList.toggle('on', x.dataset.r === rmode));
    $('yrow').style.display = rmode === 'year' ? '' : 'none';
    $('drow').style.display = rmode === 'year' ? 'none' : '';
  };
  paintR();
  $('rchips').onclick = e => { const c = e.target.closest('.chip'); if (!c) return; rmode = c.dataset.r; try { localStorage.setItem('gpsa-ledger-rmode', rmode); } catch (e2) {} paintR(); };
  // item no printed top-right of the card: "SOS." + the item's GIMIS code (e.g. 22 -> SOS.22)
  const cardCode = it => { const c = String(it && it.code != null ? it.code : '').trim(); return !c ? '' : (/^SOS\./i.test(c) ? c.toUpperCase() : 'SOS.' + c); };
  const loadCode = () => {};
  cCat.onchange = v => { cat = v; renderItems(); loadCode(); };

  const cache = { all: null, mine: null };   // item lists are fetched once per session; switching depot is then instant
  let myDepot = null; // the depot of the logged-in GIMIS session (token report belongs to it)
  const uKey = () => (conn && conn.user) || '';   // cached lists are kept per logged-in user
  const TTL_ALL = 6 * 3600e3;
  async function loadMyDepot() {
    if (myDepot && myDepot.uuid) return myDepot;
    const found = {};
    try {
      const tp = ((conn.templates || {})[LIST_OP] || {}).pageableParam || {};
      const d = await call(LIST_OP, LIST_Q, { pageableParam: { first: 0, size: 1, sortBy: typeof tp.sortBy === 'string' && tp.sortBy ? tp.sortBy : 'id', sortDirection: dirCase(tp.sortDirection, 'ASC') } });
      const r = d && d.content && d.content[0];
      if (r) { found.uuid = r.shopStoreUuid || ''; found.name = (r.shopStore && r.shopStore.name) || ''; }
    } catch (e) { lastDebug.myDepotError = String(e.message || e); }
    myDepot = found; lastDebug.myDepot = found; return found;
  }
  const depotNameOf = u => (depots.find(d => d.uuid === u) || {}).name || '';
  const isOwnDepot = () => {
    if (!depotUuid) return true;
    const m = myDepot || {}, n = depotNameOf(depotUuid);
    return !!((m.uuid && m.uuid === depotUuid) || (m.name && n && m.name.trim().toLowerCase() === n.trim().toLowerCase()));
  };
  let depots = [], depotUuid = '';
  
  function renderDepots() {
    cDepot.set([{ v: '', t: 'My depot (default)' }, ...depots.map(d => ({ v: d.uuid, t: d.name }))]);
    cDepot.value = depots.some(d => d.uuid === depotUuid) ? depotUuid : '';
    depotUuid = cDepot.value;
  }
  async function loadDepots(force) {
    const uk = uKey();
    if (!force && uk && !depots.length) {
      const c = await kv.get('depots:' + uk);
      if (c && c.rows && c.rows.length) { depots = c.rows; renderDepots(); if (Date.now() - c.t < TTL_ALL) return; }
    }
    try {
      const rows = await pagedFast(DEPOT_OP, DEPOT_Q, {}, 100, 'name');
      depots = rows.filter(d => d && d.uuid && d.name && d.active !== false).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      lastDebug.depotCount = depots.length;
      if (uk && depots.length) kv.set('depots:' + uk, { t: Date.now(), rows: depots });
    } catch (e) { lastDebug.depotError = String(e.message || e); }
    renderDepots();
  }
  cDepot.onchange = v => { depotUuid = v; if (depotUuid && !(myDepot && myDepot.uuid)) loadMyDepot().then(() => loadItems()); else loadItems(); };

  // raw GraphQL rows are turned into small objects right away (the big "all depots" list stays light in memory and filtering is instant)
  const slim = r => ({
    binCardId: r.id, itemId: r.item.id, name: r.item.itemName || r.item.description || ('Item ' + r.item.id), code: r.item.itemCode || r.item.id,
    stock: r.currentStock, unit: r.item.unitOfMeasure || '', group: r.itemGroup && r.itemGroup.groupName, groupCode: (r.itemGroup && r.itemGroup.groupCode) || '', depot: r.shopStore && r.shopStore.name, shopUuid: r.shopStoreUuid || '',
  });
  const slimAll = raw => raw.filter(r => r && r.item && r.active !== false).map(slim);
  const showItems = rows => {
    items = rows; lastDebug.listSample = rows.slice(0, 2);
    const depot = (items[0] && items[0].depot) || (depotUuid ? depotNameOf(depotUuid) : '') || (myDepot && myDepot.name) || '';
    setStatus(depot ? 'Depot: ' + depot : 'Connected to GIMIS');
    renderItems(); loadCode();
  };
  const rememberMyDepot = rows => { if (rows[0] && rows[0].shopUuid) myDepot = { uuid: rows[0].shopUuid, name: rows[0].depot || '' }; };

  // SIMPLE LOGIC: the item list is ALWAYS your own depot's bin card (one light request, saved for next time).
  // Item ids are the same in every depot, so for another depot we only change the depot used when the report is requested
  // (binCardItemTransactionsByShopUuidAndItemId: depot uuid + item id). Nothing is loaded for "all depots".
  const forDepot = rows => {
    if (!depotUuid || isOwnDepot()) return rows;
    const dn = depotNameOf(depotUuid);
    return rows.map(r => ({ ...r, depot: dn, shopUuid: depotUuid, stock: '' }));
  };
  let loadSeq = 0;
  async function loadItems(force) {
    const seq = ++loadSeq;
    busy(true); say('Loading items from GIMIS...', 'info');
    try {
      await refreshConn();
      const uk = uKey();
      const fresh = async (partial) => {
        const raw = await pagedFast(LIST_OP, LIST_Q, {}, 100, 'id',
          (d, n) => { if (seq === loadSeq) setStatus('Loading items... page ' + d + ' of ' + n); },
          partial ? (part, total) => { if (seq !== loadSeq) return; const r = slimAll(part); rememberMyDepot(r); showItems(forDepot(r)); setStatus('Loading items... ' + part.length + (total ? ' of ' + total : '')); } : null);
        const rows = slimAll(raw);
        cache.mine = rows; rememberMyDepot(rows);
        if (uk && rows.length) kv.set('mine:' + uk, { t: Date.now(), rows, myDepot });
        return rows;
      };
      let c = null;
      if (!cache.mine && force !== true && uk) { c = await kv.get('mine:' + uk); if (c && c.rows && c.rows.length) { cache.mine = c.rows; if (c.myDepot && c.myDepot.uuid) myDepot = c.myDepot; } else c = null; }
      if (cache.mine && seq === loadSeq && (c || !force)) {
        // instant: show the saved list now, refresh quietly
        showItems(forDepot(cache.mine)); say('', ''); busy(false);
        if (c) {
          setStatus($('status').textContent + ' - updating...');
          fresh(false).then(rows => { if (seq === loadSeq) showItems(forDepot(rows)); }).catch(e => { lastDebug.refreshError = String(e.message || e); if (seq === loadSeq) setStatus($('status').textContent.replace(' - updating...', '')); });
        }
      } else {
        const rows = await fresh(true);
        if (seq !== loadSeq) return;
        if (!myDepot || !myDepot.uuid) await loadMyDepot();
        showItems(forDepot(rows));
        if (!rows.length) say('No bin card items were returned for your account.', 'warn'); else say('', '');
      }
      if (!depots.length) setTimeout(() => { if (!depots.length) loadDepots(force === true); }, 1200);   // depot list only after the items are on screen
    } catch (e) {
      lastDebug.loadError = String(e.message || e);
      setStatus('Not connected');
      say('Could not load items: ' + (e.message || e) + '\n\nTip: ' + (isBusy(e) ? 'GIMIS is busy right now. Wait a few seconds and press "Reload items".' : 'open the Bin Card page in GIMIS (Inventory > Bin Card) so the extension can pick up the connection, then press "Load items" again.'), 'err');
    } finally { if (seq === loadSeq) busy(false); }
  }
  $('reload').onclick = () => { cache.mine = null; depots = []; myDepot = null; loadItems(true); };


  /** Reports > Inventory > Depot Issue Notes (XLSX) -> tokens for the ISSUE rows */
  async function fetchTokenRows(from, to) {
    const tpl = (conn.templates || {})[EXP_OP] || {};
    const fmt = Core.dateParamFormatter(tpl.startDate);
    const docType = typeof tpl.exportDocType === 'string' && tpl.exportDocType ? tpl.exportDocType : 'XLSX';
    const d = await call(EXP_OP, EXP_Q, { exportDocType: docType, startDate: fmt(from, false), endDate: fmt(to, true) }, 55000);
    const dbg = lastDebug.tokens = { docType, code: d && d.code, dataType: typeof (d && d.data) };
    let data = d && d.data;
    if (data && typeof data === 'object') data = data.data || data.content || data.url || data.fileContent || JSON.stringify(data);
    if (!data) throw new Error('GIMIS returned no report data (code ' + (d && d.code) + ')');
    data = String(data); dbg.dataStart = data.slice(0, 40);
    let b64;
    if (/^https?:\/\//i.test(data) || data.startsWith('/')) b64 = await bridge('fetchb64', { url: new URL(data, location.href).href });
    else b64 = data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    let bytes; try { bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); } catch (e) { throw new Error('Report data is not base64/xlsx'); }
    const sheets = await window.XlsxReader.readXlsx(bytes);
    const sheet = sheets.slice().sort((a, b) => b.rows.length - a.rows.length)[0];
    if (!sheet) throw new Error('Report has no sheet');
    dbg.firstRows = sheet.rows.slice(0, 6);
    return sheet.rows;
  }
  function loadTokens(rep, rows, from, to, item, opts) {
    const info = Core.attachTokens(rep, rows, from, to, item.name, opts);
    Object.assign(lastDebug.tokens || (lastDebug.tokens = {}), { info });
    return info;
  }

  async function generate() {
    if (!items.length) await loadItems();   // one button does everything: loads the list first if needed
    const yearly = rmode === 'year', y1 = Number($('yfrom').value), y2 = Number($('yto').value);
    const from = yearly ? y1 + '-01-01' : $('from').value;
    const to = yearly ? (y2 >= curYear ? today : y2 + '-12-31') : $('to').value;
    const sel = cItem.value;
    if (!sel) { if (items.length) say('Select an item first.', 'warn'); return; }
    if (!from || !to) return say('Select both FROM and TO dates.', 'warn');
    if (yearly && y1 > y2) return say('FROM year must not be after TO year.', 'warn');
    if (from > to) return say('FROM date must not be after TO date.', 'warn');
    const item = items.find(i => String(i.binCardId) === sel);
    const t0 = Date.now();
    const rtype = rmode;   // fixed for this run, even if the user taps another type while loading
    busy(true); say('Fetching stock data from GIMIS...', 'info');
    try {
      await refreshConn();
      const other = !isOwnDepot(), txOp = other ? TXD_OP : TX_OP, txQ = other ? TXD_Q : TX_Q, txVars = other ? { shopStoreUuid: item.shopUuid || depotUuid } : {};
      const tpl = (conn.templates || {})[txOp] || (conn.templates || {})[TX_OP] || {};
      const fmt = Core.dateParamFormatter(tpl.startDate || tpl.endDate);
      const tokP = vmode === 'tok' && rtype === 'detail' ?   // summaries leave VOUCHER NO empty, so the slow token report is skipped
         fetchTokenRows(from, to).then(rows => ({ rows }), e => ({ err: e })) : null;   // runs in parallel with the transactions
      const tpO = (tpl.pageableParam || {});
      // EVERY transaction of the range, fetched month by month and checked against GIMIS's newest one
      const retry = async f => { let err; for (let k = 0; k < 4; k++) { try { return await f(); } catch (e) { err = e; if (!isBusy(e)) throw e; await sleep(500 * (k + 1)); } } throw err; };
      const page = (id, a, b, first, size, dir) => retry(() => call(txOp, txQ, { ...txVars, itemId: Number(id), startDate: a ? fmt(a, false) : undefined, endDate: fmt(b, true),
        pageableParam: { first, size, sortBy: tpO.sortBy || 'createdAt', sortDirection: dirCase(tpO.sortDirection, dir) } }));
      const fetchTx = async id => {
        const newest = await page(id, null, to, 0, 5, 'DESC');   // asked first: sales made while we download cannot cause a false alarm
        const list = await Core.fetchAll({ request: (a, b, first, size) => page(id, a, b, first, size, 'ASC'), from, to,
          onProg: (d, n) => say('Fetching transactions... part ' + d + ' of ' + n, 'info') });
        const have = new Set(list.map(t => t.id));
        const lost = ((newest && newest.content) || []).filter(t => { const p = Core.localParts(t.createdAt); return p && p.ymd >= from && p.ymd <= to && !have.has(t.id); });
        if (lost.length) throw new Error('Incomplete data: GIMIS has newer transactions (' + Core.displayDate(Core.localParts(lost[0].createdAt).ymd) + ') than the ones downloaded. No report was made, please try again');
        return list;
      };
      const openCall = id => call(txOp, txQ, { ...txVars, itemId: Number(id), endDate: fmt(Core.addDays(from, -1), true),
        pageableParam: { first: 0, size: 5, sortBy: tpO.sortBy || 'createdAt', sortDirection: dirCase(tpO.sortDirection, 'DESC') } }).then(d => ({ d }), e => ({ e }));
      const openP = openCall(item.itemId);   // runs while the pages download (only used if needed)
      let txs = await fetchTx(item.itemId), usedId = 'item.id';
      let rep = Core.buildReport(txs, from, to, item.itemId);
      if (!rep.fetched && item.binCardId !== item.itemId) { txs = await fetchTx(item.binCardId); rep = Core.buildReport(txs, from, to, item.itemId); usedId = 'binCard.id'; }

      let note = '';
      let r2 = null;
      try {   // last transactions before FROM: opening balance fallback + the price in force at the opening
        const o = usedId === 'item.id' ? await openP : await openCall(item.binCardId);
        if (o.e) throw o.e;
        r2 = Core.buildReport((o.d && o.d.content) || [], '9999-12-31', '9999-12-31', item.itemId);
      } catch (e) { lastDebug.openingError = String(e.message || e); }
      if (rep.needOpeningFallback) {
        if (r2 && r2.opening != null) rep.opening = r2.opening;
        if (rep.opening == null) { rep.opening = 0; note = '\nWARNING: opening balance (Bal C/F) could not be found - set to 0. Please check.'; }
        let b = rep.opening; rep.rows.forEach(r => { b += r.kind === 'R' ? r.qty : -r.qty; r.balance = b; }); rep.closing = b;
      }
      let tokInfo = null, tokErr = '';
      if (vmode === 'rq') rep.rows.forEach(r => { if (r.kind === 'I') r.voucher = r.track || ''; });
      if (tokP && rep.rows.some(r => r.kind === 'I')) {
        const tr = await tokP;
        if (tr.err) { tokErr = String(tr.err.message || tr.err); lastDebug.tokenError = tokErr; }
        else {
          try { tokInfo = loadTokens(rep, tr.rows, from, to, item, { trackingOnly: other }); if (tokInfo.error) tokErr = tokInfo.error; }
          catch (e) { tokErr = String(e.message || e); lastDebug.tokenError = tokErr; }
        }
        if (other && tokErr) tokErr = 'the GIMIS token report belongs to your logged-in depot (' + ((myDepot && myDepot.name) || 'unknown') + '), not ' + (item.depot || 'this depot') + '. To get tokens for this depot, log in to GIMIS with that depot, then generate again';
      }
      lastDebug.report = { opening: rep.opening, closing: rep.closing, rows: rep.rows.length, mismatches: rep.mismatches, semantics: rep.semantics, statuses: rep.statuses, usedId, fetched: rep.fetched, from, to };
      lastDebug.txSample = txs.slice(0, 3);
      if (!rep.rows.length) { say('No transactions found for ' + item.name + ' between ' + Core.displayDate(from) + ' and ' + Core.displayDate(to) + '.' + note, 'warn'); return; }

      // ---- VALUE column: price per litre in force for every balance row (from GIMIS transaction prices; gaps use the last known price) ----
      const pick = p => !p ? 0 : (pmode === 'sale' ? (p.sale || 0) : (p.buy || p.recv || 0));
      let openP2 = pick(rep.openPrice) || pick(r2 && r2.openPrice);
      let cur = openP2, missing = 0;
      for (const x of rep.rows) { const v = pick(x.price); if (v > 0) cur = v; x.unitPrice = cur; if (!(cur > 0)) missing++; }
      if (!(openP2 > 0)) { const f = rep.rows.find(x => x.unitPrice > 0); openP2 = f ? f.unitPrice : 0; }
      if (!(rep.rows[0] && rep.rows[0].unitPrice > 0) && openP2 > 0) rep.rows.forEach(x => { if (!(x.unitPrice > 0)) x.unitPrice = openP2; });
      lastDebug.price = { mode: pmode, openingPrice: openP2, missing, sample: rep.rows.slice(0, 3).map(x => x.price) };
      if (!(openP2 > 0)) note += '\nWARNING: no ' + (pmode === 'sale' ? 'selling' : 'buying') + ' price found in GIMIS for this item - VALUE column will be 0. Try the other price option.';
      const outRows = rtype === 'detail' ? rep.rows : Core.summarize(rep.rows, rtype, rep.opening);
      say('Building STORE LEDGER Excel (' + outRows.length + ' rows)...', 'info');
      const bytes = await Xlsx.buildAsync({
        good: item.name, itemNo: cardCode(item), classNo: item.groupCode || '', unit: item.unit || '', depot: item.depot, openPrice: openP2,
        periodText: 'FROM ' + Core.displayDate(from) + ' TO ' + Core.displayDate(to),
        opening: rep.opening, rows: outRows, pageRows: 35,
      });
      const fname = ('STORE_LEDGER_' + (other && item.depot ? item.depot + '_' : '') + item.name + '_' + from + '_to_' + to + (rtype === 'detail' ? '' : '_' + { day: 'DAILY', month: 'MONTHLY', year: 'YEARLY' }[rtype]) + '.xlsx').replace(/[^\w.\-]+/g, '_');
      const inApp = !!(window.__BINCARD_APP__ && window.flutter_inappwebview && window.flutter_inappwebview.callHandler);
      if (inApp) {
        let bin = ''; for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
        await window.flutter_inappwebview.callHandler('saveXlsx', fname, btoa(bin));
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        const a = document.createElement('a'); a.href = url; a.download = fname; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 15000);
      }

      const issues = rep.rows.filter(r => r.kind === 'I').length;
      const unk = Object.entries(rep.statuses).map(([k, v]) => k + '=' + (v.kind === 'R' ? 'receipt' : 'issue') + ' (' + v.count + ')').join(', ');
      const filled = vmode === 'tok' ? (tokInfo ? tokInfo.matched : 0) : vmode === 'rq' ? rep.rows.filter(r => r.kind === 'I' && r.voucher).length : 0;
      const what = vmode === 'rq' ? 'Voucher numbers' : 'Tokens';
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      let text = 'Done: ' + fname + '\nBal C/F: ' + rep.opening + '   Receipts: ' + rep.totalReceipts + '   Issues: ' + rep.totalIssues + '   Closing (Bal B/F): ' + rep.closing + (openP2 > 0 ? '\nValue price (' + (pmode === 'sale' ? 'selling' : 'buying') + '): ' + openP2 + ' at opening' : '') + '\nRows: ' + rep.rows.length + '   ' + (vmode === 'none' ? 'VOUCHER NO: empty' : what + ' filled: ' + filled + '/' + issues) + '   Time: ' + secs + 's\nGIMIS status mapping: ' + unk + note;
      const miss = vmode === 'none' || rtype !== 'detail' ? 0 : issues - filled;
      if (rtype !== 'detail') text = 'Done: ' + fname + '\nBal C/F: ' + rep.opening + '   Receipts: ' + rep.totalReceipts + '   Issues: ' + rep.totalIssues + '   Closing (Bal B/F): ' + outRows[outRows.length - 1].balance + '\nRows: ' + outRows.length + ' (one per ' + rtype + ', from ' + rep.rows.length + ' transactions)   Time: ' + secs + 's' + note;
      else if (vmode === 'none') text += '\n\nVOUCHER NO left empty as requested.';
      else if (vmode === 'tok' && tokErr) text += '\n\nNOTE: tokens could not be filled (' + tokErr + '). VOUCHER NO left empty.';
      else if (miss) text += '\n\nNOTE: ' + miss + ' ISSUE row(s) had no ' + (vmode === 'rq' ? 'voucher number' : 'matching token') + ' - VOUCHER NO left empty.';
      const perYear = {}; for (const r of rep.rows) perYear[r.ymd.slice(0, 4)] = (perYear[r.ymd.slice(0, 4)] || 0) + 1;
      if (from.slice(0, 4) !== to.slice(0, 4)) { const years = []; for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y + ': ' + (perYear[y] || 'none')); text += '\nTransactions found in GIMIS per year: ' + years.join(' | '); }
      const gaps = rtype === 'detail' ? [] : outRows.filter(x => x.diff);
      if (gaps.length) { text += '\n\nWARNING: Balance is taken from GIMIS, but in ' + gaps.length + ' row(s) it does not equal previous balance + Received - Issued. Check in GIMIS: ' + gaps.slice(0, 10).map(x => x.date + ' (' + (x.diff > 0 ? '+' : '') + x.diff + ')').join(', ') + (gaps.length > 10 ? ' ...' : ''); say(text, 'warn'); }
      else if (rtype === 'detail' && rep.mismatches) { text += '\n\nWARNING: ' + rep.mismatches + ' row(s) where our balance differs from GIMIS stock. Please check the result.'; say(text, 'warn'); }
      else say(text, note || (vmode === 'tok' && tokErr) || miss ? 'warn' : 'ok');
    } catch (e) {
      lastDebug.genError = String(e.message || e);
      say('Failed: ' + (e.message || e) + '', 'err');
    } finally { busy(false); }
  }
  $('gen').onclick = generate;

  setInterval(async () => {
    if (document.hidden || !wrap.classList.contains('open')) return;
    if (items.length && conn.captured) return;   // everything is loaded: no more background work
    const c = await refreshConn(); if (!items.length) setStatus(c.captured ? 'Connected to GIMIS (' + c.endpoint + ')' : 'Waiting for GIMIS connection...');
  }, 4000);

  // ---------- app mode: open automatically once the user is logged in to GIMIS ----------
  if (window.__BINCARD_APP__) {
    let autoDone = false;
    setInterval(async () => {
      if (document.hidden) return;
      const onLogin = /^\/login/i.test(location.pathname);
      if (onLogin) { if (wrap.classList.contains('open')) setOpen(false); autoDone = false; return; }
      if (autoDone) return;
      const c = await refreshConn();
      if (c && c.captured) { autoDone = true; setOpen(true); }
    }, 2000);
  }
})();
