/* Service worker: vault (optionally encrypted), messaging, QR screen capture, context menu, hotkey. */
importScripts('lib/i18n.js', 'lib/otp.js', 'lib/jsQR.js');

const DEFAULT_SETTINGS = {
  seed: 'system',          // 'system' or '#rrggbb'
  theme: 'system',         // 'system' | 'light' | 'dark'
  showChip: true,          // inline button inside detected OTP fields
  autoFill: true,          // auto-insert on bound sites
  autoSubmit: false,       // press Enter after auto-insert
  sync: false,             // mirror vault to chrome.storage.sync (Google account of the browser)
};

let accounts = null;       // decrypted cache, null when locked/not loaded
let vaultMeta = null;      // { encrypted, salt, iv, data } as stored

/* ---------- crypto ---------- */
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}
async function sessionKey() {
  const { vaultKey } = await chrome.storage.session.get('vaultKey');
  if (!vaultKey) return null;
  return crypto.subtle.importKey('raw', unb64(vaultKey), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function rememberKey(key) {
  const raw = await crypto.subtle.exportKey('raw', key);
  await chrome.storage.session.set({ vaultKey: b64(raw) });
}

/* ---------- vault ---------- */
async function loadVault() {
  const { vault } = await chrome.storage.local.get('vault');
  vaultMeta = vault || { encrypted: false, accounts: [] };
  if (!vaultMeta.encrypted) { accounts = (vaultMeta.accounts || []).map(OTP.normalize); return; }
  if (accounts) return;
  const key = await sessionKey();
  if (!key) { accounts = null; return; }
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vaultMeta.iv) }, key, unb64(vaultMeta.data));
    accounts = JSON.parse(dec.decode(plain)).map(OTP.normalize);
  } catch { accounts = null; await chrome.storage.session.remove('vaultKey'); }
}
async function ensure() { if (accounts === null || vaultMeta === null) await loadVault(); return accounts; }

async function persist() {
  const updatedAt = Date.now();
  if (vaultMeta && vaultMeta.encrypted) {
    const key = await sessionKey();
    if (!key) throw new Error(t('vault_locked'));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(accounts)));
    vaultMeta = { encrypted: true, salt: vaultMeta.salt, iv: b64(iv), data: b64(data), updatedAt };
  } else {
    vaultMeta = { encrypted: false, accounts, updatedAt };
  }
  await chrome.storage.local.set({ vault: vaultMeta });
  chrome.runtime.sendMessage({ type: 'vaultChanged' }).catch(() => {});
  pushSync().catch(e => console.warn('sync push failed', e));
}

/* ---------- sync via Google account (chrome.storage.sync, 8 KB/item → chunks) ---------- */
const CHUNK = 7000;
let applyingRemote = false;
async function pushSync(force) {
  if (applyingRemote) return;
  if (!(await getSettings()).sync) return;
  const { vault } = await chrome.storage.local.get('vault');
  if (!vault) return;
  const json = JSON.stringify(vault);
  const parts = {};
  const n = Math.ceil(json.length / CHUNK);
  for (let i = 0; i < n; i++) parts['vault_' + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
  const old = await chrome.storage.sync.get('vault_meta');
  if (!force && old.vault_meta && old.vault_meta.updatedAt >= (vault.updatedAt || 0)) return;
  await chrome.storage.sync.set({ ...parts, vault_meta: { n, updatedAt: vault.updatedAt || Date.now() } });
  const stale = []; for (let i = n; i < ((old.vault_meta && old.vault_meta.n) || 0); i++) stale.push('vault_' + i);
  if (stale.length) await chrome.storage.sync.remove(stale);
}
async function pullSync() {
  if (!(await getSettings()).sync) return false;
  const { vault_meta } = await chrome.storage.sync.get('vault_meta');
  if (!vault_meta) return false;
  const { vault } = await chrome.storage.local.get('vault');
  if (vault && (vault.updatedAt || 0) >= vault_meta.updatedAt) return false;
  const keys = Array.from({ length: vault_meta.n }, (_, i) => 'vault_' + i);
  const got = await chrome.storage.sync.get(keys);
  let remote;
  try { remote = JSON.parse(keys.map(k => got[k] || '').join('')); } catch { return false; }
  // a local vault that has never been synced is merged, not overwritten
  applyingRemote = true;
  try {
    const localAccounts = vault && !vault.encrypted ? vault.accounts || [] : [];
    await chrome.storage.local.set({ vault: remote });
    vaultMeta = null; accounts = null;
    await loadVault();
    if (accounts && localAccounts.length) {
      applyingRemote = false;
      await addAccounts(localAccounts);
    }
  } finally { applyingRemote = false; }
  chrome.runtime.sendMessage({ type: 'vaultChanged' }).catch(() => {});
  return true;
}
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'sync' && ch.vault_meta) pullSync().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => pullSync().catch(() => {}));

async function setPassword(oldPw, newPw) {
  await ensure();
  if (vaultMeta.encrypted) {
    if (!(await unlock(oldPw))) throw new Error(t('wrong_current_password'));
  }
  if (!newPw) { // remove protection
    vaultMeta = { encrypted: false };
    await chrome.storage.session.remove('vaultKey');
    return persist();
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(newPw, salt);
  await rememberKey(key);
  vaultMeta = { encrypted: true, salt: b64(salt) };
  return persist();
}

async function unlock(pw) {
  const { vault } = await chrome.storage.local.get('vault');
  if (!vault || !vault.encrypted) return true;
  try {
    const key = await deriveKey(pw, unb64(vault.salt));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv) }, key, unb64(vault.data));
    accounts = JSON.parse(dec.decode(plain)).map(OTP.normalize);
    vaultMeta = vault;
    await rememberKey(key);
    return true;
  } catch { return false; }
}
async function lock() {
  await chrome.storage.session.remove('vaultKey');
  if (vaultMeta && vaultMeta.encrypted) accounts = null;
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

/* ---------- accounts ---------- */
function dupKey(a) { return a.secret + '|' + a.account.toLowerCase(); }
async function addAccounts(list) {
  await ensure(); if (!accounts) throw new Error(t('vault_locked'));
  const existing = new Set(accounts.map(dupKey));
  let added = 0, skipped = 0;
  const renames = [];
  for (const raw of list) {
    const a = OTP.normalize(raw);
    if (!OTP.isValidSecret(a.secret)) { skipped++; continue; }
    if (existing.has(dupKey(a))) { skipped++; continue; }
    // same key under another name → don't duplicate, offer to rename the existing account
    const same = accounts.find(x => x.secret === a.secret && x.type === a.type);
    if (same) {
      if ((same.issuer || '') !== (a.issuer || '') || same.account.toLowerCase() !== a.account.toLowerCase())
        renames.push({ id: same.id, oldIssuer: same.issuer, oldAccount: same.account, issuer: a.issuer, account: a.account });
      else skipped++;
      continue;
    }
    accounts.push(a); existing.add(dupKey(a)); added++;
  }
  if (added) await persist();
  const out = { added, skipped, renames };
  if (renames.length) { out.renameToken = crypto.randomUUID(); pendingRenames.set(out.renameToken, renames); setTimeout(() => pendingRenames.delete(out.renameToken), 10 * 60 * 1000); }
  return out;
}
const pendingRenames = new Map();
async function confirmRenames(token, ids) {
  const list = pendingRenames.get(token); pendingRenames.delete(token);
  if (!list) return { error: t('confirm_expired') };
  await ensure(); if (!accounts) throw new Error(t('vault_locked'));
  let n = 0;
  for (const r of list) {
    if (ids && !ids.includes(r.id)) continue;
    const a = accounts.find(x => x.id === r.id); if (!a) continue;
    a.issuer = r.issuer || a.issuer; a.account = r.account || a.account; n++;
  }
  await persist();
  return { renamed: n };
}

/* ---------- site matching ---------- */
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9а-яіїєґ]/g, '');
function hostMatches(host, site) {
  host = host.toLowerCase(); site = String(site).toLowerCase().replace(/^www\./, '');
  return host === site || host.endsWith('.' + site) || host.replace(/^www\./, '') === site;
}
function scoreFor(a, host) {
  const bound = a.sites.filter(s => hostMatches(host, s.host));
  if (bound.length) return { score: 100, bound };
  const labels = host.toLowerCase().split('.');
  const iss = norm(a.issuer);
  if (iss && iss.length >= 3 && labels.some(l => norm(l) === iss || (iss.length >= 4 && norm(l).includes(iss)))) return { score: 60 };
  const mailDomain = (a.account.split('@')[1] || '').toLowerCase();
  if (mailDomain && hostMatches(host, mailDomain)) return { score: 30 };
  if (iss && norm(host).includes(iss)) return { score: 20 };
  return { score: 0 };
}

async function codesForHost(host, tabId) {
  await ensure();
  if (!accounts) return { locked: true, items: [] };
  const now = Date.now();
  const login = await lastLogin(tabId, host);
  const items = await Promise.all(accounts.map(async a => {
    let { score, bound } = scoreFor(a, host);
    // which account is signing in right now: login stored with the binding, or the account name itself
    const loginMatch = !!login && ((bound || []).some(b => sameLogin(b.login, login)) || sameLogin(a.account, login));
    if (loginMatch) score += 50;
    const g = a.type === 'hotp' ? { code: null, remaining: null, period: null } : await OTP.generate(a, now);
    return {
      id: a.id, issuer: a.issuer, account: a.account, type: a.type, digits: a.digits,
      code: g.code, remaining: g.remaining, period: g.period,
      score, bound: !!bound, selectors: bound ? bound.map(b => b.selector).filter(Boolean) : [], autofill: a.autofill,
      loginMatch, logins: bound ? bound.map(b => b.login).filter(Boolean) : [],
    };
  }));
  items.sort((x, y) => y.score - x.score);
  return { locked: false, items, login, settings: await getSettings() };
}

async function unbindSite(id, host, selector, login) {
  await ensure(); if (!accounts) throw new Error(t('vault_locked'));
  const a = accounts.find(x => x.id === id); if (!a) return;
  host = host.replace(/^www\./, '');
  const hit = s => hostMatches(host, s.host) && (selector === undefined || s.selector === selector) && (!login || !s.login || sameLogin(s.login, login));
  a.sites = a.sites.filter(s => !hit(s));
  await persist();
  dropUnusedAccess(host).catch(() => {});
}

async function codeFor(id) {
  await ensure(); if (!accounts) return null;
  const a = accounts.find(x => x.id === id); if (!a) return null;
  if (a.type === 'hotp') {
    const code = await OTP.hotp(a.secret, a.counter, a);
    a.counter++; await persist();
    return code;
  }
  return (await OTP.generate(a)).code;
}

/* the login typed on the first sign-in step of this tab — lets several accounts share one site */
async function lastLogin(tabId, host) {
  if (tabId == null) return '';
  const k = 'login_' + tabId;
  const v = (await chrome.storage.session.get(k))[k];
  if (!v || Date.now() - v.at > 30 * 60 * 1000 || !hostMatches(host, v.host)) return '';
  return v.login;
}
const sameLogin = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

async function bindSite(id, host, selector, login) {
  await ensure(); if (!accounts) throw new Error(t('vault_locked'));
  const a = accounts.find(x => x.id === id); if (!a) throw new Error(t('account_not_found'));
  host = host.replace(/^www\./, '');
  selector = selector || ''; login = login || '';
  if (a.sites.some(s => s.host === host && s.selector === selector && (s.login || '') === login)) return;
  const blank = a.sites.findIndex(s => s.host === host && !s.selector && (!s.login || s.login === login));
  if (blank >= 0) Object.assign(a.sites[blank], { selector, login });
  else a.sites.push({ host, selector, login });
  await persist();
}

/* ---------- QR from screen ---------- */
async function decodeRegion(tab, rect) {
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const blob = await (await fetch(dataUrl)).blob();
  const full = await createImageBitmap(blob);
  const tries = [];
  if (rect) {
    const s = rect.dpr || 1;
    const sx = Math.max(0, Math.round(rect.x * s)), sy = Math.max(0, Math.round(rect.y * s));
    const sw = Math.min(full.width - sx, Math.round(rect.w * s)), sh = Math.min(full.height - sy, Math.round(rect.h * s));
    if (sw > 10 && sh > 10) tries.push([sx, sy, sw, sh]);
  }
  tries.push([0, 0, full.width, full.height]);
  for (const [sx, sy, sw, sh] of tries) {
    // decode at native size and, for small regions, at 2x — helps tiny on-screen QRs
    for (const scale of (sw < 400 ? [2, 1] : [1])) {
      const w = Math.round(sw * scale), h = Math.round(sh * scale);
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(full, sx, sy, sw, sh, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const r = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
      if (r && r.data) return r.data;
    }
  }
  return null;
}

/* ---------- per-site access (optional host permissions) ----------
   Nothing is injected anywhere by default. activeTab covers user-initiated actions (popup, context menu,
   hotkeys). Sites the user links get a host permission and a registered content script for autofill. */
const originsFor = host => { host = String(host || '').replace(/^www\./, ''); return [`https://${host}/*`, `http://${host}/*`, `https://www.${host}/*`, `http://www.${host}/*`]; };
async function hostGranted(host) {
  try { return await chrome.permissions.contains({ origins: [`https://${String(host).replace(/^www\./, '')}/*`] }); } catch { return false; }
}
async function syncContentScripts() {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = origins.filter(o => o === '<all_urls>' || /^(https?|\*):\/\//.test(o));
  try { await chrome.scripting.unregisterContentScripts({ ids: ['autoauth'] }); } catch {}
  if (!matches.length) return;
  await chrome.scripting.registerContentScripts([{ id: 'autoauth', matches, js: ['lib/i18n.js', 'content.js'], runAt: 'document_idle', allFrames: true, persistAcrossSessions: true }]);
}
chrome.permissions.onAdded.addListener(() => syncContentScripts().catch(console.warn));
chrome.permissions.onRemoved.addListener(() => syncContentScripts().catch(console.warn));
chrome.runtime.onStartup.addListener(() => syncContentScripts().catch(console.warn));
async function dropUnusedAccess(host) {
  await ensure(); if (!accounts) return;
  const h = String(host).replace(/^www\./, '');
  if (accounts.some(a => a.sites.some(s => hostMatches(h, s.host)))) return;
  try { await chrome.permissions.remove({ origins: originsFor(h) }); } catch {}
}
async function openGrant(host) {
  await chrome.windows.create({ url: chrome.runtime.getURL('grant.html?host=' + encodeURIComponent(String(host).replace(/^www\./, ''))), type: 'popup', width: 440, height: 360, focused: true });
}

async function ensureContent(tabId) {
  try { await chrome.tabs.sendMessage(tabId, { type: 'ping' }, { frameId: 0 }); return true; }
  catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: false }, files: ['lib/i18n.js', 'content.js'] });
      return true;
    } catch { return false; }
  }
}

async function startRegion(tabId) {
  const tab = tabId ? await chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || !/^(https?|file):/.test(tab.url || '')) throw new Error(t('cant_scan_page'));
  if (!(await ensureContent(tab.id))) throw new Error(t('cant_connect_page'));
  await chrome.tabs.sendMessage(tab.id, { type: 'regionStart' }, { frameId: 0 });
}

/* ---------- messaging ---------- */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply, e => reply({ error: e.message || String(e) }));
  return true;
});

async function handle(msg, sender) {
  const fromContent = !!sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''));
  switch (msg.type) {
    /* safe for content scripts */
    case 'codesForHost': return codesForHost(msg.host, sender.tab && sender.tab.id);
    case 'rememberLogin': {
      if (!sender.tab || !msg.login) return { ok: false };
      await chrome.storage.session.set({ ['login_' + sender.tab.id]: { host: msg.host, login: String(msg.login).slice(0, 200), at: Date.now() } });
      return { ok: true };
    }
    case 'codeFor': return { code: await codeFor(msg.id) };
    case 'bindSite': await bindSite(msg.id, msg.host, msg.selector, await lastLogin(sender.tab && sender.tab.id, msg.host)); return { ok: true };
    case 'unbindSite': await unbindSite(msg.id, msg.host, msg.selector, msg.anyLogin ? undefined : await lastLogin(sender.tab && sender.tab.id, msg.host)); return { ok: true };
    case 'regionSelected': {
      const text = await decodeRegion(sender.tab, msg.rect);
      if (!text) return { error: t('no_qr_region') };
      try {
        const list = OTP.parseAny(text);
        return { preview: list.map(a => ({ issuer: a.issuer, account: a.account, type: a.type })), token: await stashPending(list) };
      } catch (e) { return { error: e.message }; }
    }
    case 'confirmRenames': return confirmRenames(msg.token, msg.ids);
    case 'setPendingBind': {
      if (!sender.tab) return { ok: false };
      await chrome.storage.session.set({ ['pb_' + sender.tab.id]: { id: msg.id, host: msg.host, selector: msg.selector, issuer: msg.issuer, account: msg.account, at: Date.now() } });
      return { ok: true };
    }
    case 'takePendingBind': {
      if (!sender.tab) return {};
      const k = 'pb_' + sender.tab.id;
      const got = (await chrome.storage.session.get(k))[k];
      if (!got) return {};
      if (msg.peek) return { pending: got };
      await chrome.storage.session.remove(k);
      if (Date.now() - got.at > 3 * 60 * 1000 || !hostMatches(msg.host, got.host)) return {};
      return { pending: got };
    }
    case 'dropPendingBind': if (sender.tab) await chrome.storage.session.remove('pb_' + sender.tab.id); return { ok: true };
    case 'confirmPending': {
      const list = pending.get(msg.token); pending.delete(msg.token);
      if (!list) return { error: t('confirm_expired') };
      return addAccounts(list);
    }
    case 'getSettings': return getSettings();
    case 'hostAccess': return { granted: await hostGranted(msg.host) };
    case 'requestHostAccess': await openGrant(msg.host); return { ok: true };
    case 'openPopup': try { await chrome.action.openPopup(); } catch {} return { ok: true };
  }
  if (fromContent) return { error: 'forbidden' };
  /* extension pages only */
  switch (msg.type) {
    case 'state': {
      await ensure();
      const { vault } = await chrome.storage.local.get('vault');
      return { encrypted: !!(vault && vault.encrypted), locked: accounts === null, accounts: accounts || [], settings: await getSettings() };
    }
    case 'addAccounts': return addAccounts(msg.accounts);
    case 'dropUnusedAccess': await dropUnusedAccess(msg.host); return { ok: true };
    case 'updateAccount': {
      await ensure(); const i = accounts.findIndex(a => a.id === msg.account.id);
      if (i < 0) throw new Error(t('account_not_found'));
      accounts[i] = OTP.normalize({ ...accounts[i], ...msg.account }); await persist(); return { ok: true };
    }
    case 'deleteAccount': await ensure(); accounts = accounts.filter(a => a.id !== msg.id); await persist(); return { ok: true };
    case 'reorder': {
      await ensure(); const map = new Map(accounts.map(a => [a.id, a]));
      accounts = msg.ids.map(id => map.get(id)).filter(Boolean).concat(accounts.filter(a => !msg.ids.includes(a.id)));
      await persist(); return { ok: true };
    }
    case 'hotpNext': return { code: await codeFor(msg.id) };
    case 'revealSecret': {
      await ensure();
      const { vault } = await chrome.storage.local.get('vault');
      if (vault && vault.encrypted) {
        try {
          const key = await deriveKey(msg.password || '', unb64(vault.salt));
          await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv) }, key, unb64(vault.data));
        } catch { return { error: t('wrong_password') }; }
      }
      const a = accounts && accounts.find(x => x.id === msg.id);
      if (!a) return { error: t('account_not_found') };
      return { secret: a.secret, uri: OTP.toOtpauth(a), account: a };
    }
    case 'unlock': return { ok: await unlock(msg.password) };
    case 'lock': await lock(); return { ok: true };
    case 'setPassword': await setPassword(msg.oldPassword, msg.newPassword); return { ok: true };
    case 'saveSettings': {
      const before = await getSettings();
      const s = { ...before, ...msg.settings };
      await chrome.storage.local.set({ settings: s });
      if (s.sync && !before.sync) { if (!(await pullSync())) await pushSync(true); }
      return s;
    }
    case 'startRegion': await startRegion(msg.tabId); return { ok: true };
    case 'export': await ensure(); return { accounts };
    case 'importText': {
      let list;
      try { list = OTP.parseBackup(msg.text); } catch (e) { return { error: e.message }; }
      return addAccounts(list);
    }
    case 'parseQrText': {
      try { return { accounts: OTP.parseAny(msg.text) }; } catch (e) { return { error: e.message }; }
    }
    case 'syncNow': { const pulled = await pullSync(); if (!pulled) await pushSync(true); return { ok: true }; }
  }
  return { error: 'unknown message' };
}

const pending = new Map();
async function stashPending(list) {
  const token = crypto.randomUUID();
  pending.set(token, list);
  setTimeout(() => pending.delete(token), 5 * 60 * 1000);
  return token;
}

/* ---------- context menu & hotkey ---------- */
chrome.runtime.onInstalled.addListener(() => {
  syncContentScripts().catch(console.warn);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'otp-fill', title: t('menu_fill'), contexts: ['editable'] });
    chrome.contextMenus.create({ id: 'otp-bind', title: t('menu_bind'), contexts: ['editable'] });
    chrome.contextMenus.create({ id: 'otp-scan', title: t('menu_scan'), contexts: ['page', 'image'] });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  if (info.menuItemId === 'otp-scan') return startRegion(tab.id).catch(() => {});
  if (!(await ensureContent(tab.id))) return;
  chrome.tabs.sendMessage(tab.id, { type: info.menuItemId === 'otp-bind' ? 'pickerBind' : 'pickerFill' }, { frameId: info.frameId });
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (cmd === 'fill-otp' && (await ensureContent(tab.id))) chrome.tabs.sendMessage(tab.id, { type: 'hotkeyFill' });
  if (cmd === 'scan-region') startRegion(tab.id).catch(() => {});
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.vault) { vaultMeta = null; if (!ch.vault.newValue?.encrypted) accounts = null; }
});
