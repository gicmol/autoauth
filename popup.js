applyI18n();
/* Popup UI */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const send = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let st = { accounts: [], settings: {}, encrypted: false, locked: false };
let view = 'list', viewArg = null, query = '';
const codes = {};          // id -> { code, remaining, period }
const hotpShown = {};      // id -> code revealed for HOTP

/* ---------- utils ---------- */
function toast(text, err = false) {
  const el = $('#toast');
  el.innerHTML = icon(err ? 'close' : 'check') + `<span>${esc(text)}</span>`;
  el.classList.toggle('err', !!err);
  el.classList.add('show');
  // longer messages stay longer: ~60 ms per character, 1.6–7 s
  const ms = Math.min(7000, Math.max(1600, String(text).length * 60));
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), ms);
}
/* screen scan impossible on this tab (chrome://, new tab, Web Store, PDF viewer…) → explain + offer the other ways */
function regionUnavailable(msg) {
  const d = overlay(`<h3>${t('scan_screen')}</h3><p>${esc(msg)}</p>
    <div style="display:flex;flex-direction:column;gap:8px">
      <button class="opt" data-alt="file"><div class="ic">${icon('image')}</div><div><b>${t('image_or_backup')}</b><small>${t('image_or_backup_sub')}</small></div></button>
      <button class="opt" data-alt="camera"><div class="ic">${icon('camera')}</div><div><b>${t('camera')}</b><small>${t('camera_sub')}</small></div></button>
      <button class="opt" data-alt="manual"><div class="ic">${icon('key')}</div><div><b>${t('enter_setup_key')}</b><small>${t('enter_setup_key_sub')}</small></div></button>
    </div>
    <div class="row"><button class="btn btn-text" data-act="close">${t('close')}</button></div>`, 'dialog');
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-alt]'); if (!b) return;
    if (b.dataset.alt === 'manual') return go('add');
    chrome.tabs.create({ url: chrome.runtime.getURL('scan.html#' + b.dataset.alt) }); window.close();
  });
}
function fmt(code) {
  if (!code) return '';
  if (code.length === 6) return code.slice(0, 3) + ' ' + code.slice(3);
  if (code.length === 8) return code.slice(0, 4) + ' ' + code.slice(4);
  if (code.length === 7) return code.slice(0, 3) + ' ' + code.slice(3);
  return code;
}
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
async function copy(text, what = t('code_copied')) {
  await navigator.clipboard.writeText(text);
  toast(what);
}
const typeLabel = a => ({ hotp: 'HOTP', steam: 'Steam', battle: 'Battle.net' })[a.type] || '';

/* ---------- data ---------- */
const originsFor = host => [`https://${host}/*`, `http://${host}/*`, `https://www.${host}/*`, `http://www.${host}/*`];
let accessHost = null;   // current tab's site: linked to an account but autofill access not granted yet
async function checkAccess() {
  accessHost = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:/.test(tab.url || '')) return;
    const host = new URL(tab.url).hostname.replace(/^www\./, '');
    const linked = st.accounts.some(a => a.sites.some(x => host === x.host || host.endsWith('.' + x.host)));
    if (linked && !(await chrome.permissions.contains({ origins: [`https://${host}/*`] }))) accessHost = host;
  } catch {}
}
async function load() {
  st = await send('state');
  if (!st.locked) await checkAccess();
  for (const a of st.accounts) if (a.type !== 'hotp') codes[a.id] = await OTP.generate(a);
  render();
}
async function tick() {
  if (view !== 'list' || st.locked) return;
  const now = Date.now();
  for (const a of st.accounts) {
    if (a.type === 'hotp') continue;
    const g = await OTP.generate(a, now);
    codes[a.id] = g;
    const card = document.querySelector(`.card[data-id="${a.id}"]`);
    if (!card) continue;
    const low = g.remaining <= 5;
    const c = $('.code', card);
    c.textContent = fmt(g.code); c.classList.toggle('low', low);
    const ring = $('.ring', card);
    ring.classList.toggle('low', low);
    $('.fg', ring).style.strokeDashoffset = String(62.83 * (1 - g.remaining / g.period));
    $('span', ring).textContent = g.remaining;
  }
}
setInterval(tick, 1000);
chrome.runtime.onMessage.addListener(m => { if (m.type === 'vaultChanged') load(); });

/* ---------- render ---------- */
function render() {
  closeOverlays();
  if (st.locked) return renderLock();
  ({ list: renderList, add: renderForm, edit: renderEdit, secret: renderSecret, settings: renderSettings })[view]();
}

function header(title, { back = true, actions = '' } = {}) {
  return `<header class="top">${back ? `<button class="icon-btn" data-act="back" title="${t('back')}">${icon('back')}</button><h2>${esc(title)}</h2>` : `<h1>${esc(title)}</h1>`}${actions}</header>`;
}

function cardHtml(a) {
  const g = codes[a.id] || {};
  const low = g.remaining <= 5;
  const hosts = [...new Set(a.sites.map(x => x.host))];
  const tip = a.sites.map(x => x.host + (x.login ? ' · ' + x.login : '')).join('\n');
  const site = hosts.length ? `<div class="sites-row" title="${esc(tip)}">${hosts.slice(0, hosts.length > 2 ? 1 : 2).map(h => `<span class="site-chip">${icon('link')}<span>${esc(h.replace(/^www\./, ''))}</span></span>`).join('')}${hosts.length > 2 ? `<span class="site-chip site-more">+${hosts.length - 1}</span>` : ''}</div>` : '';
  const isHotp = a.type === 'hotp';
  const code = isHotp ? (hotpShown[a.id] ? fmt(hotpShown[a.id]) : '••• •••') : fmt(g.code);
  const side = isHotp
    ? `<button class="icon-btn" data-act="hotp" title="${t('next_code')}">${icon('refresh')}</button>`
    : `<div class="ring ${low ? 'low' : ''}"><svg viewBox="0 0 24 24"><circle class="bg" cx="12" cy="12" r="10"/><circle class="fg" cx="12" cy="12" r="10" stroke-dasharray="62.83" style="stroke-dashoffset:${62.83 * (1 - (g.remaining || 0) / (g.period || 30))}"/></svg><span>${g.remaining ?? ''}</span></div>`;
  return `<div class="card" tabindex="0" draggable="true" data-id="${a.id}" title="${t('click_to_copy')}">
    <div class="avatar" style="--h:${hue(a.issuer || a.account)}">${esc((a.issuer || a.account || '?').trim()[0]?.toUpperCase() || '?')}</div>
    <div class="issuer">${esc(a.issuer || a.account)}${typeLabel(a) ? `<span class="badge">${typeLabel(a)}</span>` : ''}</div>
    <div class="code ${low && !isHotp ? 'low' : ''} ${isHotp && !hotpShown[a.id] ? 'hidden' : ''}">${code}</div>
    <div class="acct">${a.issuer ? `<span>${esc(a.account)}</span>` : ''}</div>${site}
    <div class="side">${side}<button class="icon-btn more" data-act="menu" title="${t('more')}">${icon('more')}</button></div>
    <div class="copied-flash"></div>
  </div>`;
}

function filtered() {
  const q = query.trim().toLowerCase();
  if (!q) return st.accounts;
  return st.accounts.filter(a => (a.issuer + ' ' + a.account + ' ' + a.sites.map(s => s.host).join(' ')).toLowerCase().includes(q));
}

function renderList() {
  const lockBtn = st.encrypted ? `<button class="icon-btn" data-act="lock" title="${t('lock')}">${icon('lock')}</button>` : '';
  const list = filtered();
  let body;
  if (!st.accounts.length) {
    body = `<div class="empty"><div class="big">${icon('shield')}</div><h3>${t('empty_title')}</h3>
      <p>${t('empty_text')}</p>
      <button class="btn btn-filled" data-act="add">${icon('add')}${t('add_account')}</button>
      <div class="tip" style="justify-content:center;margin-top:14px">${t('or_paste_qr')} <kbd>⌘V</kbd></div></div>`;
  } else if (!list.length) {
    body = `<div class="empty"><p>${t('nothing_found_for')}${esc(query)}»</p></div>`;
  } else body = list.map(cardHtml).join('');
  if (accessHost && st.accounts.length) body = `<div class="access">${icon('link')}<span>${esc(t('site_access_off', accessHost))}</span><button class="btn btn-tonal" data-act="grant">${t('enable')}</button></div>` + body;
  app.innerHTML = header(t('app_name'), { back: false, actions: `${lockBtn}<button class="icon-btn" data-act="settings" title="${t('settings')}">${icon('settings')}</button>` })
    + (st.accounts.length ? `<div class="search">${icon('search')}<input id="q" placeholder="${t('search')}" value="${esc(query)}" autocomplete="off"><kbd>/</kbd></div>` : '')
    + `<main class="main scroll">${body}</main>`
    + (st.accounts.length ? `<button class="fab" data-act="add">${icon('add')}${t('add')}</button>` : '');
  const q = $('#q');
  if (q) q.addEventListener('input', () => { query = q.value; const m = $('.main'); const l = filtered(); m.innerHTML = l.length ? l.map(cardHtml).join('') : `<div class="empty"><p>${t('nothing_found_for')}${esc(query)}»</p></div>`; bindDrag(); });
  bindDrag();
}

/* drag & drop ordering */
function bindDrag() {
  let dragId = null;
  $$('.card').forEach(c => {
    c.addEventListener('dragstart', e => { dragId = c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
    c.addEventListener('dragend', () => { c.classList.remove('dragging'); $$('.drop-before').forEach(x => x.classList.remove('drop-before')); });
    c.addEventListener('dragover', e => { e.preventDefault(); $$('.drop-before').forEach(x => x.classList.remove('drop-before')); if (c.dataset.id !== dragId) c.classList.add('drop-before'); });
    c.addEventListener('drop', async e => {
      e.preventDefault();
      if (!dragId || dragId === c.dataset.id) return;
      const ids = st.accounts.map(a => a.id).filter(id => id !== dragId);
      ids.splice(ids.indexOf(c.dataset.id), 0, dragId);
      st.accounts = ids.map(id => st.accounts.find(a => a.id === id));
      render();
      await send('reorder', { ids });
    });
  });
}

/* ---------- overlays ---------- */
function closeOverlays() { $$('.scrim, .menu, .sheet, .dialog', app).forEach(e => e.remove()); }
function overlay(html, cls) {
  closeOverlays();
  const scrim = document.createElement('div'); scrim.className = 'scrim'; scrim.dataset.act = 'close';
  if (cls === 'menu') scrim.style.background = 'transparent';
  const el = document.createElement('div'); el.className = cls; el.innerHTML = html;
  app.append(scrim, el);
  return el;
}

function openMenu(btn, a) {
  const m = overlay(`
    ${a.type !== 'hotp' ? `<button data-m="copy">${icon('copy')}${t('copy_code')}</button>` : ''}
    <button data-m="secret">${icon('key')}${t('show_secret')}</button>
    <button data-m="edit">${icon('link')}${t('sites_autofill')}</button>
    <button data-m="edit">${icon('edit')}${t('edit')}</button>
    <hr><button data-m="delete" class="danger">${icon('delete')}${t('delete')}</button>`, 'menu');
  const r = btn.getBoundingClientRect(), ar = app.getBoundingClientRect();
  const top = Math.min(r.bottom - ar.top + 4, ar.height - m.offsetHeight - 8);
  m.style.top = Math.max(8, top) + 'px';
  if (document.documentElement.dir === 'rtl') m.style.left = (r.left - ar.left + 4) + 'px';
  else m.style.right = (ar.right - r.right + 4) + 'px';
  btn.setAttribute('aria-expanded', 'true');
  m.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const act = b.dataset.m;
    if (act === 'copy') { copy(codes[a.id].code); closeOverlays(); }
    else if (act === 'secret') go('secret', a.id);
    else if (act === 'edit') go('edit', a.id);
    else if (act === 'delete') confirmDelete(a);
  });
}

function confirmDelete(a) {
  const d = overlay(`<h3>${t('delete_account_q')}</h3><p><b>${esc(a.issuer || a.account)}</b>${a.issuer ? ' · ' + esc(a.account) : ''}<br>${t('delete_warning')}</p>
    <div class="row"><button class="btn btn-text" data-act="close">${t('cancel')}</button><button class="btn btn-filled" style="background:var(--error);color:#fff" data-d="ok">${t('delete')}</button></div>`, 'dialog');
  $('[data-d=ok]', d).onclick = async () => { await send('deleteAccount', { id: a.id }); view = 'list'; await load(); toast(t('deleted')); };
}

function openAddSheet() {
  const s = overlay(`<div class="grab"></div><h3>${t('add_account')}</h3>
    <button class="opt" data-add="region"><div class="ic">${icon('region')}</div><div><b>${t('scan_screen')}</b><small>${t('scan_screen_sub')}</small></div></button>
    <button class="opt" data-add="camera"><div class="ic">${icon('camera')}</div><div><b>${t('camera')}</b><small>${t('camera_sub')}</small></div></button>
    <button class="opt" data-add="file"><div class="ic">${icon('image')}</div><div><b>${t('image_or_backup')}</b><small>${t('image_or_backup_sub')}</small></div></button>
    <button class="opt" data-add="manual"><div class="ic">${icon('key')}</div><div><b>${t('enter_setup_key')}</b><small>${t('enter_setup_key_sub')}</small></div></button>
    <div class="tip">${icon('image')}${t('paste_tip')} <kbd>⌘V</kbd></div>`, 'sheet');
  s.addEventListener('click', async e => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    const k = b.dataset.add;
    if (k === 'manual') return go('add');
    if (k === 'camera' || k === 'file') { chrome.tabs.create({ url: chrome.runtime.getURL('scan.html#' + k) }); return window.close(); }
    if (k === 'region') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const r = await send('startRegion', { tabId: tab && tab.id });
      if (r && r.error) return regionUnavailable(r.error);
      window.close();
    }
  });
}

function confirmAdd(list) {
  const d = overlay(`<h3>${list.length > 1 ? `${t('accounts_found')} ${list.length}` : t('add_account_q')}</h3>
    <ul class="accs">${list.map(a => `<li><b>${esc(a.issuer || a.account)}</b>${a.issuer ? `<small>${esc(a.account)}</small>` : ''}</li>`).join('')}</ul>
    <div class="row"><button class="btn btn-text" data-act="close">${t('cancel')}</button><button class="btn btn-filled" data-d="ok">${t('add')}</button></div>`, 'dialog');
  $('[data-d=ok]', d).onclick = async () => {
    const r = await send('addAccounts', { accounts: list });
    if (r.error) return toast(r.error, true);
    view = 'list'; await load();
    afterAdd(r);
  };
}
function afterAdd(r, okText) {
  if (r.renames && r.renames.length) return renameDialog(r);
  toast(r.added ? (okText || `${t('added')} ${r.added}` + (r.skipped ? `${t('skipped_dups')} ${r.skipped}` : '')) : t('already_exist'));
}
function renameDialog(r) {
  const nm = (i, a) => esc(i ? `${i} · ${a}` : a);
  const d = overlay(`<h3>${t('key_exists_title')}</h3><p>${t('rename_q')}</p>
    <ul class="accs">${r.renames.map(x => `<li><small>${nm(x.oldIssuer, x.oldAccount)}</small><b>→ ${nm(x.issuer, x.account)}</b></li>`).join('')}</ul>
    ${r.added ? `<p style="margin:8px 0 0">${t('added')} ${r.added}</p>` : ''}
    <div class="row"><button class="btn btn-text" data-act="close">${t('keep_old')}</button><button class="btn btn-filled" data-d="ren">${t('update_name')}</button></div>`, 'dialog');
  $('[data-d=ren]', d).onclick = async () => {
    const x = await send('confirmRenames', { token: r.renameToken });
    if (x.error) return toast(x.error, true);
    await load(); toast(t('name_updated'));
  };
}

/* ---------- manual add form ---------- */
function renderForm() {
  const pre = viewArg || {};
  app.innerHTML = header(t('new_account')) + `<form class="form scroll" id="f" autocomplete="off">
    <label class="field"><span>${t('service')}</span><input class="input" name="issuer" placeholder="${t('service_ph')}" value="${esc(pre.issuer)}"></label>
    <label class="field"><span>${t('account')}</span><input class="input" name="account" placeholder="${t('account_ph')}" value="${esc(pre.account)}"></label>
    <label class="field"><span>${t('your_key')}</span><input class="input mono" name="secret" placeholder="xxxx xxxx xxxx xxxx" value="${esc(pre.secret)}" required spellcheck="false">
      <small class="hint" id="kh">${t('key_hint')}</small></label>
    <div class="field"><span>${t('key_type')}</span><div class="segmented" id="kind">
      <button type="button" data-v="totp" aria-pressed="true">${t('time_based')}</button><button type="button" data-v="hotp" aria-pressed="false">${t('counter_based')}</button></div></div>
    <details><summary>${t('advanced')}</summary><div class="grid">
      <label class="field"><span>${t('format')}</span><select class="input" name="format"><option value="std">${t('standard')}</option><option value="steam">Steam Guard</option><option value="battle">Blizzard / Battle.net</option></select></label>
      <label class="field"><span>${t('key_encoding')}</span><select class="input" name="encoding"><option value="base32">Base32</option><option value="hex">HEX</option></select></label>
      <label class="field"><span>${t('algorithm')}</span><select class="input" name="algorithm"><option>SHA1</option><option>SHA256</option><option>SHA512</option></select></label>
      <label class="field"><span>${t('digits')}</span><select class="input" name="digits"><option>6</option><option>7</option><option>8</option></select></label>
      <label class="field" id="pf"><span>${t('period_s')}</span><input class="input" name="period" type="number" min="5" max="300" value="30"></label>
      <label class="field" id="cf" hidden><span>${t('counter')}</span><input class="input" name="counter" type="number" min="0" value="0"></label>
    </div></details>
    <div class="preview" id="pv" hidden><div><small>${t('current_code')}</small><div class="code" id="pvc"></div></div><div class="ring" id="pvr"></div></div>
    <div class="actions"><button type="button" class="btn btn-text" data-act="back">${t('cancel')}</button><button class="btn btn-filled" id="save" disabled>${t('add')}</button></div>
  </form>`;
  const f = $('#f');
  let kind = 'totp';
  $('#kind').onclick = e => { const b = e.target.closest('button'); if (!b) return; kind = b.dataset.v; $$('#kind button').forEach(x => x.setAttribute('aria-pressed', x === b)); upd(); };
  const build = () => {
    const fd = Object.fromEntries(new FormData(f));
    const type = fd.format === 'steam' ? 'steam' : fd.format === 'battle' ? 'battle' : kind;
    return OTP.normalize({ ...fd, type, encoding: fd.encoding, digits: +fd.digits, period: +fd.period, counter: +fd.counter });
  };
  async function upd() {
    const sec = f.secret.value.trim();
    if (/^otpauth(-migration)?:/i.test(sec)) {
      try {
        const list = OTP.parseAny(sec);
        if (list.length > 1) return confirmAdd(list);
        const a = list[0];
        f.issuer.value = a.issuer; f.account.value = a.account; f.secret.value = a.secret;
        f.algorithm.value = a.algorithm; f.digits.value = a.digits; f.period.value = a.period; f.counter.value = a.counter;
        f.format.value = a.type === 'steam' ? 'steam' : 'std';
        kind = a.type === 'hotp' ? 'hotp' : 'totp';
        $$('#kind button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === kind));
      } catch (e) { $('#kh').textContent = e.message; $('#kh').classList.add('err'); }
    }
    const fmtSel = f.format.value;
    $('#cf').hidden = kind !== 'hotp' || fmtSel !== 'std'; $('#pf').hidden = kind === 'hotp' || fmtSel !== 'std';
    f.digits.disabled = f.algorithm.disabled = fmtSel !== 'std';
    let a, ok = false;
    try { a = build(); ok = !!f.secret.value.trim() && OTP.isValidSecret(a.secret); } catch {}
    const kh = $('#kh');
    f.secret.classList.toggle('invalid', !!f.secret.value.trim() && !ok);
    if (f.secret.value.trim() && !ok) { kh.textContent = f.encoding.value === 'hex' ? t('key_must_hex') : t('key_must_b32'); kh.classList.add('err'); }
    else if (!/^otpauth/.test(f.secret.value)) { kh.textContent = t('key_hint'); kh.classList.remove('err'); }
    $('#save').disabled = !ok || !(f.issuer.value.trim() || f.account.value.trim());
    $('#pv').hidden = !ok || a.type === 'hotp';
    if (ok && a.type !== 'hotp') { const g = await OTP.generate(a); $('#pvc').textContent = fmt(g.code); }
  }
  f.addEventListener('input', upd); f.addEventListener('change', upd);
  const iv = setInterval(() => { if (!document.body.contains(f)) return clearInterval(iv); upd(); }, 1000);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const r = await send('addAccounts', { accounts: [build()] });
    if (r.error) return toast(r.error, true);
    view = 'list'; await load();
    if (r.renames && r.renames.length) return renameDialog(r);
    toast(r.added ? t('account_added') : t('account_exists'));
  });
  upd(); f.issuer.focus();
}

/* ---------- edit (incl. sites) ---------- */
function renderEdit() {
  const a = st.accounts.find(x => x.id === viewArg); if (!a) return go('list');
  const sites = [...a.sites];
  app.innerHTML = header(t('edit')) + `<form class="form scroll" id="f" autocomplete="off">
    <label class="field"><span>${t('service')}</span><input class="input" name="issuer" value="${esc(a.issuer)}"></label>
    <label class="field"><span>${t('account')}</span><input class="input" name="account" value="${esc(a.account)}"></label>
    <div class="section"><h4>${t('autofill')}</h4><div class="group">
      <div class="item"><div class="txt"><b>${t('autofill_code')}</b><small>${t('autofill_code_sub')}</small></div><label class="switch"><input type="checkbox" name="autofill" ${a.autofill ? 'checked' : ''}></label></div>
    </div></div>
    <div class="field"><span>${t('linked_sites')}</span><div class="sites" id="sites"></div>
      <div style="display:flex;gap:8px"><input class="input" id="newsite" placeholder="example.com"><button type="button" class="btn btn-tonal" id="addsite">${t('add')}</button></div>
      <small class="hint">${t('linked_sites_hint')}</small></div>
    <div class="actions" style="justify-content:space-between"><button type="button" class="btn btn-danger" id="del">${icon('delete')}${t('delete')}</button>
      <div><button type="button" class="btn btn-text" data-act="back">${t('cancel')}</button><button class="btn btn-filled">${t('save')}</button></div></div>
  </form>`;
  const drawSites = () => {
    $('#sites').innerHTML = sites.length ? sites.map((s, i) => `<div class="chip">${icon('link')}<span>${esc(s.host)}${s.login ? ` · ${esc(t('login_as', s.login))}` : ''}${s.selector ? `<br><small>${esc(s.selector)}</small>` : ''}</span><button type="button" class="icon-btn" data-rm="${i}" title="${t('unbind')}">${icon('close')}</button></div>`).join('')
      : '<small class="hint">' + t('no_sites_hint') + '</small>';
  };
  drawSites();
  $('#sites').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { sites.splice(+b.dataset.rm, 1); drawSites(); } };
  $('#addsite').onclick = () => {
    let h = $('#newsite').value.trim(); if (!h) return;
    try { h = new URL(h.includes('://') ? h : 'https://' + h).hostname.replace(/^www\./, ''); } catch { return toast(t('bad_address')); }
    if (!sites.some(s => s.host === h)) sites.push({ host: h, selector: '' });
    chrome.permissions.request({ origins: originsFor(h) }).catch(() => {});
    $('#newsite').value = ''; drawSites();
  };
  $('#del').onclick = () => confirmDelete(a);
  $('#f').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    await send('updateAccount', { account: { id: a.id, issuer: f.issuer.value, account: f.account.value, autofill: f.autofill.checked, sites } });
    for (const h of new Set(a.sites.map(x => x.host))) if (!sites.some(x => x.host === h)) await send('dropUnusedAccess', { host: h });
    view = 'list'; await load(); toast(t('saved'));
  });
}

/* ---------- reveal secret ---------- */
function renderSecret(password) {
  const a = st.accounts.find(x => x.id === viewArg); if (!a) return go('list');
  if (st.encrypted && password === undefined) {
    app.innerHTML = header(t('secret_key')) + `<div class="lock"><div class="big">${icon('key')}</div><h3>${t('confirm_password')}</h3>
      <p class="hint">${t('to_show_key_for')} <b>${esc(a.issuer || a.account)}</b></p>
      <form id="pf"><input class="input" type="password" name="pw" placeholder="${t('password')}" autofocus><button class="btn btn-filled">${t('show')}</button></form></div>`;
    $('#pf').onsubmit = e => { e.preventDefault(); renderSecret(e.target.pw.value); };
    return;
  }
  send('revealSecret', { id: a.id, password }).then(r => {
    if (r.error) { toast(r.error); return st.encrypted ? renderSecret() : go('list'); }
    const qr = qrcode(0, 'M'); qr.addData(r.uri); qr.make();
    const grouped = r.secret.match(/.{1,4}/g).join(' ');
    app.innerHTML = header(t('secret_key')) + `<div class="form scroll"><div class="secret-box">
      <div style="text-align:center"><b>${esc(a.issuer || a.account)}</b><br><small class="hint">${esc(a.issuer ? a.account : '')}</small></div>
      <div class="qrbox">${qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>
      <small class="hint">${t('scan_in_other_app')}</small>
      <div class="field" style="width:100%"><span>${t('key_b32')}</span><div class="keyline"><code>${esc(grouped)}</code><button class="icon-btn" data-c="key" title="${t('copy_key')}">${icon('copy')}</button></div></div>
      <div class="field" style="width:100%"><span>${t('otpauth_link')}</span><div class="keyline"><code class="uri">${esc(r.uri)}</code><button class="icon-btn" data-c="uri" title="${t('copy_link')}">${icon('copy')}</button></div></div>
      <div class="field" style="width:100%"><span>${t('parameters')}</span><small class="hint">${esc(typeLabel(a) || (a.type === 'hotp' ? 'HOTP' : 'TOTP'))} · ${a.algorithm} · ${a.digits} ${t('digits_sep')} ${a.type === 'hotp' ? t('counter_lc') + a.counter : a.period + t('s_unit')}</small></div>
      <div class="warn">${icon('shield')}<span>${t('secret_warning')}</span></div>
    </div></div>`;
    $$('[data-c]').forEach(b => b.onclick = () => copy(b.dataset.c === 'key' ? r.secret : r.uri, b.dataset.c === 'key' ? t('key_copied') : t('link_copied')));
  });
}

/* ---------- settings ---------- */
const SEEDS = ['#0B57D0', '#00897B', '#2E7D32', '#F9A825', '#E8590C', '#D81B60', '#7E57C2', '#546E7A'];
function renderSettings() {
  const s = st.settings;
  const seg = (name, opts) => `<div class="segmented" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${s[name] === v}">${l}</button>`).join('')}</div>`;
  const sw = (name, title, sub) => `<div class="item"><div class="txt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div><label class="switch"><input type="checkbox" data-sw="${name}" ${s[name] ? 'checked' : ''}></label></div>`;
  app.innerHTML = header(t('settings')) + `<div class="form scroll" style="gap:0">
    <div class="section"><h4>${t('appearance')}</h4><div class="group">
      <div class="item">${icon('palette')}<div class="txt"><b>${t('theme')}</b></div></div>
      <div style="padding:0 14px 12px">${seg('theme', [['system', t('system')], ['light', t('light')], ['dark', t('dark')]])}</div>
      <div class="item" style="border-top:1px solid var(--outline-variant)"><div class="txt"><b>${t('accent_color')}</b><small>${Theme.systemAccentAvailable() ? t('accent_system') : t('accent_unavailable')}</small></div></div>
      <div class="swatches"><button class="sw system" data-seed="system" aria-pressed="${s.seed === 'system'}" title="${t('system_color')}"></button>${SEEDS.map(c => `<button class="sw" style="--c:${c}" data-seed="${c}" aria-pressed="${s.seed === c}"></button>`).join('')}</div>
    </div></div>
    <div class="section"><h4>${t('autofill')}</h4><div class="group">
      ${sw('showChip', t('chip_setting'), t('chip_setting_sub'))}
      ${sw('autoFill', t('autofill_setting'), t('autofill_setting_sub'))}
      ${sw('autoSubmit', t('autosubmit'), t('autosubmit_sub'))}
      <div class="item click" data-act="shortcuts">${icon('keyboard')}<div class="txt"><b>${t('shortcuts')}</b><small>${t('shortcuts_sub')}</small></div></div>
    </div></div>
    <div class="section"><h4>${t('security')}</h4><div class="group">
      <div class="item click" data-act="password">${icon('lock')}<div class="txt"><b>${st.encrypted ? t('change_password') : t('set_password')}</b><small>${st.encrypted ? t('keys_encrypted') : t('keys_unencrypted')}</small></div></div>
      ${st.encrypted ? `<div class="item click" data-act="nopassword">${icon('lockOpen')}<div class="txt"><b>${t('disable_encryption')}</b></div></div>` : ''}
    </div></div>
    <div class="section"><h4>${t('sync_backup')}</h4><div class="group">
      ${sw('sync', t('sync_google'), st.encrypted ? t('sync_sub_enc') : t('sync_sub_plain'))}
      <div class="item click" data-act="export-json">${icon('download')}<div class="txt"><b>${t('export_json')}</b><small>${t('export_json_sub')}</small></div></div>
      <div class="item click" data-act="export-txt">${icon('download')}<div class="txt"><b>${t('export_txt')}</b></div></div>
      <div class="item click" data-act="import">${icon('upload')}<div class="txt"><b>${t('import')}</b><small>${t('import_sub')}</small></div></div>
    </div></div>
  </div>`;
  const save = async patch => { st.settings = await send('saveSettings', { settings: patch }); Theme.apply(st.settings); };
  $$('[data-seg]').forEach(g => g.onclick = e => { const b = e.target.closest('button'); if (!b) return; $$('button', g).forEach(x => x.setAttribute('aria-pressed', x === b)); save({ [g.dataset.seg]: b.dataset.v }); });
  $$('[data-seed]').forEach(b => b.onclick = () => { $$('[data-seed]').forEach(x => x.setAttribute('aria-pressed', x === b)); save({ seed: b.dataset.seed }); });
  $$('[data-sw]').forEach(i => i.onchange = () => save({ [i.dataset.sw]: i.checked }));
}

function download(name, text, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function doExport(kind) {
  const { accounts } = await send('export');
  const date = new Date().toISOString().slice(0, 10);
  if (kind === 'txt') return download(`2fa-backup-${date}.txt`, accounts.map(OTP.toOtpauth).join('\n'), 'text/plain');
  // authenticator.cc-compatible map keyed by id, plus our extra fields
  const out = {};
  for (const a of accounts) out[a.id] = { account: a.account, issuer: a.issuer, secret: a.secret, type: a.type, counter: a.counter, period: a.period, digits: a.digits, algorithm: a.algorithm, sites: a.sites, autofill: a.autofill };
  download(`2fa-backup-${date}.json`, JSON.stringify(out, null, 2), 'application/json');
}

function passwordDialog(remove) {
  const d = overlay(`<h3>${remove ? t('disable_encryption') : st.encrypted ? t('change_password') : t('set_password')}</h3>
    <p>${remove ? t('will_be_unencrypted') : t('password_warning')}</p>
    <form id="pw" style="display:flex;flex-direction:column;gap:10px">
      ${st.encrypted ? `<input class="input" type="password" name="old" placeholder="${t('current_password')}" required>` : ''}
      ${remove ? '' : `<input class="input" type="password" name="n1" placeholder="${t('new_password')}" minlength="6" required><input class="input" type="password" name="n2" placeholder="${t('repeat_password')}" required>`}
      <div class="row"><button type="button" class="btn btn-text" data-act="close">${t('cancel')}</button><button class="btn btn-filled">${remove ? t('turn_off') : t('save')}</button></div>
    </form>`, 'dialog');
  $('#pw', d).onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    if (!remove && f.n1.value !== f.n2.value) { f.n2.classList.add('invalid'); return toast(t('passwords_mismatch')); }
    const r = await send('setPassword', { oldPassword: f.old ? f.old.value : '', newPassword: remove ? '' : f.n1.value });
    if (r.error) { d.classList.add('shake'); setTimeout(() => d.classList.remove('shake'), 400); return toast(r.error); }
    await load(); view = 'settings'; render(); toast(remove ? t('encryption_off') : t('password_saved'));
  };
}

/* ---------- lock ---------- */
function renderLock() {
  app.innerHTML = `<div class="lock"><div class="big">${icon('lock')}</div><h3>${t('locked')}</h3>
    <form id="ul"><input class="input" type="password" name="pw" placeholder="${t('password')}" autofocus><button class="btn btn-filled">${t('unlock')}</button></form></div>`;
  $('#ul').onsubmit = async e => {
    e.preventDefault();
    const r = await send('unlock', { password: e.target.pw.value });
    if (!r.ok) { const f = $('#ul'); f.classList.add('shake'); f.pw.select(); setTimeout(() => f.classList.remove('shake'), 400); return; }
    await load();
  };
}

/* ---------- routing & events ---------- */
function go(v, arg = null) { view = v; viewArg = arg; render(); $('.main, .form')?.scrollTo(0, 0); }

app.addEventListener('click', async e => {
  const tg = e.target.closest('[data-act]');
  const card = e.target.closest('.card');
  if (tg) {
    const act = tg.dataset.act;
    const a = card && st.accounts.find(x => x.id === card.dataset.id);
    if (act === 'grant') {
      const h = accessHost;
      return chrome.permissions.request({ origins: originsFor(h) }).then(ok => { if (ok) { accessHost = null; render(); toast(t('grant_ok', h)); } });
    }
    if (act === 'back') return go('list');
    if (act === 'close') return closeOverlays();
    if (act === 'add') return openAddSheet();
    if (act === 'settings') return go('settings');
    if (act === 'lock') { await send('lock'); return load(); }
    if (act === 'menu') { e.stopPropagation(); return openMenu(tg, a); }
    if (act === 'hotp') {
      const r = await send('hotpNext', { id: a.id });
      hotpShown[a.id] = r.code; await copy(r.code); return render();
    }
    if (act === 'password') return passwordDialog(false);
    if (act === 'nopassword') return passwordDialog(true);
    if (act === 'export-json') return doExport('json');
    if (act === 'export-txt') return doExport('txt');
    if (act === 'import') { chrome.tabs.create({ url: chrome.runtime.getURL('scan.html#file') }); return window.close(); }
    if (act === 'shortcuts') return chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    return;
  }
  if (card && view === 'list') copyCard(card);
});
app.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('card')) copyCard(e.target); });

async function copyCard(card) {
  const a = st.accounts.find(x => x.id === card.dataset.id);
  if (!a) return;
  if (a.type === 'hotp') { if (!hotpShown[a.id]) return toast(t('press_refresh')); return copy(hotpShown[a.id]); }
  const f = $('.copied-flash', card); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
  await copy(codes[a.id].code);
}

document.addEventListener('keydown', e => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if (e.key === '/' && !typing && view === 'list') { e.preventDefault(); $('#q')?.focus(); }
  if (e.key === 'Escape') {
    if ($('.scrim')) { e.preventDefault(); return closeOverlays(); }
    if (view !== 'list') { e.preventDefault(); return go('list'); }
    if (query) { e.preventDefault(); query = ''; render(); }
  }
});

/* paste screenshot / otpauth link anywhere in the popup */
document.addEventListener('paste', async e => {
  if (st.locked) return;
  const items = [...(e.clipboardData?.items || [])];
  const img = items.find(i => i.type.startsWith('image/'));
  if (img) {
    e.preventDefault();
    const bmp = await createImageBitmap(img.getAsFile());
    const text = decodeBitmap(bmp);
    if (!text) return toast(t('no_qr_in_image'), true);
    try { confirmAdd(OTP.parseAny(text)); } catch (err) { toast(err.message, true); }
    return;
  }
  const text = e.clipboardData.getData('text');
  if (/^otpauth(-migration)?:/i.test(text.trim()) && !/INPUT/.test(document.activeElement?.tagName)) {
    e.preventDefault();
    try { confirmAdd(OTP.parseAny(text)); } catch (err) { toast(err.message, true); }
  }
});
function decodeBitmap(bmp) {
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = new OffscreenCanvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
  const r = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
  return r && r.data;
}

load();
