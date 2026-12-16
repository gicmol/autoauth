/* Content script: OTP field detection, inline chip + dropdown, autofill, field binding, QR region selection. */
(() => {
  if (window.__otpExtLoaded) return;
  window.__otpExtLoaded = true;

  const send = (type, data = {}) => new Promise(res => {
    try { chrome.runtime.sendMessage({ type, ...data }, r => { void chrome.runtime.lastError; res(r || {}); }); }
    catch { res({}); }
  });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const HOST = (() => {
    try { const ao = location.ancestorOrigins; if (ao && ao.length) return new URL(ao[ao.length - 1]).hostname; } catch {}
    return location.hostname;
  })().replace(/^www\./, '');
  const isTop = window === window.top;

  let settings = { showChip: true, autoFill: true, autoSubmit: false, seed: 'system', theme: 'system' };
  send('getSettings').then(s => { if (s && !s.error) { settings = { ...settings, ...s }; applyTheme(); scanSoon(); } });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) { settings = { ...settings, ...ch.settings.newValue }; applyTheme(); } });

  /* ---------- shadow UI host ---------- */
  let host, shadow;
  function ui() {
    if (shadow) return shadow;
    host = document.createElement('otp-authenticator-ui');
    host.style.cssText = 'all:initial;position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>${CSS_TEXT}</style>`;
    document.documentElement.appendChild(host);
    applyTheme();
    return shadow;
  }
  function applyTheme() {
    if (!host) return;
    let seed = settings.seed;
    if (!seed || seed === 'system') {
      seed = '#0B57D0';
      try {
        if (CSS.supports('color', 'AccentColor')) {
          const p = document.createElement('span'); p.style.color = 'AccentColor'; document.documentElement.appendChild(p);
          const c = getComputedStyle(p).color; p.remove(); if (c && c !== 'rgb(0, 0, 0)') seed = c;
        }
      } catch {}
    }
    const dark = settings.theme === 'dark' || (settings.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    host.style.setProperty('--seed', seed);
    host.dataset.theme = dark ? 'dark' : 'light';
  }

  const ICON = 'M12.65 10A5.99 5.99 0 0 0 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 0 0 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z';
  const LINK = 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z';
  const LINK_OFF = 'M17 7h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1 0 1.43-.98 2.63-2.31 2.98l1.46 1.46C20.88 15.61 22 13.95 22 12c0-2.76-2.24-5-5-5zm-1 4h-2.19l2 2H16zM2 4.27l3.11 3.11A4.991 4.991 0 0 0 2 12c0 2.76 2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1 0-1.59 1.21-2.9 2.76-3.07L8.73 11H8v2h2.73L13 15.27V17h1.73l4.01 4L20 19.74 3.27 3 2 4.27z';
  const svg = (d, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24"><path d="${d}"/></svg>`;

  /* ---------- detection ---------- */
  const POS = /(one[-_ ]?time|otp|totp|2fa|two[-_ ]?factor|mfa|multi[-_ ]?factor|verif\w*[-_ ]?code|auth\w*[-_ ]?code|security[-_ ]?code|passcode|pin[-_ ]?code|sms[-_ ]?code|login[-_ ]?code|confirm\w*[-_ ]?code|authenticator|\btoken\b|\bcode\b|код|kod)/i;
  const NEG = /(promo|coupon|zip|postal|post[-_ ]?code|country|area[-_ ]?code|discount|gift|referral|invite|voucher|captcha|search|phone|e-?mail|user[-_ ]?name|cvv|cvc|card|iban|swift|bic|currency|lang|recovery|backup)/i;
  const TYPES = new Set(['', 'text', 'tel', 'number', 'password']);

  function visible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
  }
  function labelText(el) {
    let txt = '';
    if (el.labels) for (const l of el.labels) txt += ' ' + l.textContent;
    const by = el.getAttribute('aria-labelledby');
    if (by) by.split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) txt += ' ' + n.textContent; });
    return txt.slice(0, 200);
  }
  function describe(el) {
    return [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), el.getAttribute('data-testid'), el.className && String(el.className), labelText(el)].filter(Boolean).join(' ');
  }
  function isOtp(el) {
    if (!(el instanceof HTMLInputElement) || !TYPES.has(el.type) || el.disabled || el.readOnly) return false;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('one-time-code')) return true;
    if (el.type === 'password' && !POS.test(el.name + el.id + el.placeholder)) return false;
    const d = describe(el);
    if (POS.test(d) && !NEG.test(d)) return true;
    const ml = el.maxLength;
    if ((el.inputMode === 'numeric' || el.type === 'tel' || el.type === 'number' || /\[0-9\]|\\d/.test(el.pattern)) && ml >= 5 && ml <= 8 && !NEG.test(d)) return true;
    return false;
  }
  /* A row of 4–8 equally narrow inputs = one OTP code split into boxes (MUI, Ant, input-otp, custom).
     Detected by geometry, not by maxlength, because many component libraries don't set it. */
  function splitGroup(el) {
    if (!TYPES.has(el.type) || !visible(el)) return null;
    const r0 = el.getBoundingClientRect();
    if (r0.width > 90) return null;
    let p = el.parentElement;
    for (let i = 0; i < 5 && p && p !== document.body; i++, p = p.parentElement) {
      const ins = [...p.querySelectorAll('input')].filter(x => TYPES.has(x.type) && visible(x));
      if (ins.length > 8) return null;
      if (ins.length >= 4) {
        const rs = ins.map(x => x.getBoundingClientRect());
        const ws = rs.map(r => r.width);
        const row = rs.every(r => Math.abs((r.top + r.height / 2) - (rs[0].top + rs[0].height / 2)) < 8);
        if (Math.max(...ws) <= 90 && Math.max(...ws) - Math.min(...ws) <= 10 && row)
          return ins.map((x, k) => [x, rs[k].left]).sort((m, n) => m[1] - n[1]).map(m => m[0]);
        return null;
      }
    }
    return null;
  }
  const groupOf = new WeakMap();   // any box -> its group's primary input

  const fields = new Map();     // primary input -> { el, group }
  const autoDone = new WeakSet();
  let boundSelectors = [];

  function scan() {
    for (const el of document.querySelectorAll('input')) {
      if (fields.has(el) || !visible(el)) continue;
      if (groupOf.has(el)) continue;
      const group = splitGroup(el);
      if (group) {
        group.forEach(x => groupOf.set(x, group[0]));
        if (!fields.has(group[0])) register(group[0], group);
        continue;
      }
      if (isOtp(el) || boundSelectors.some(s => { try { return el.matches(s); } catch { return false; } })) register(el, null);
    }
    for (const [el] of fields) if (!el.isConnected) fields.delete(el);
  }
  let scanT = 0;
  function scanSoon() { clearTimeout(scanT); scanT = setTimeout(scan, 300); }
  new MutationObserver(scanSoon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'autocomplete', 'style', 'class', 'hidden'] });

  function register(el, group) {
    const f = { el, group };
    fields.set(el, f);
    for (const x of group || [el]) {
      x.addEventListener('focus', () => onFocus(f));
      x.addEventListener('blur', () => setTimeout(() => { if (!dropOpen && !chipHover) hideChip(); }, 150));
    }
    tryAuto(f);
    if (document.activeElement && (group || [el]).includes(document.activeElement)) onFocus(f);
  }

  /* ---------- login memory (only the username/email — never passwords) ---------- */
  const LOGIN_RE = /(user|login|email|e-mail|account|phone|логін|пошта)/i;
  function isLoginField(el) {
    if (!(el instanceof HTMLInputElement) || el.type === 'password' || el.type === 'hidden') return false;
    if (groupOf.has(el) || fields.has(el)) return false;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('one-time-code')) return false;
    if (el.type === 'email' || ac.includes('username') || ac === 'email') return true;
    if (!['text', ''].includes(el.type)) return false;
    // a text field in a form that also has a password box
    const form = el.form || el.closest('form');
    return LOGIN_RE.test(el.name + ' ' + el.id + ' ' + el.placeholder) || !!(form && form.querySelector('input[type=password]'));
  }
  function rememberFrom(el) {
    const v = (el.value || '').trim();
    if (v && v.length < 200 && isLoginField(el)) send('rememberLogin', { host: HOST, login: v });
  }
  document.addEventListener('change', e => rememberFrom(e.target), true);
  document.addEventListener('submit', e => { e.target.querySelectorAll && e.target.querySelectorAll('input').forEach(rememberFrom); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) rememberFrom(e.target); }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('button, input[type=submit], [role=button]');
    if (!b) return;
    const scope = b.form || b.closest('form') || document;
    scope.querySelectorAll('input').forEach(x => { if (x.value) rememberFrom(x); });
  }, true);

  /* ---------- codes ---------- */
  async function data() {
    const r = await send('codesForHost', { host: HOST });
    if (r && r.items) boundSelectors = r.items.flatMap(i => i.bound ? i.selectors : []);
    return r || { items: [] };
  }
  data().then(scanSoon);

  const unstableId = id => /^(:|_r_|r:|mui-|react-|ember|radix-|headlessui-)|\d{3,}|[:]/i.test(id) || id.length > 40;
  function selectorFor(el) {
    if ((el.getAttribute('autocomplete') || '').includes('one-time-code')) return 'input[autocomplete="one-time-code"]';
    if (el.name) return `input[name="${el.name.replace(/(["\\])/g, '\\$1')}"]`;
    if (el.id && !unstableId(el.id)) return '#' + CSS.escape(el.id);
    const parts = []; let n = el;
    while (n && n !== document.body && parts.length < 5) {
      let s = n.tagName.toLowerCase();
      const sib = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(n) + 1})`;
      parts.unshift(s); n = n.parentElement;
    }
    return parts.join(' > ');
  }

  function setValue(el, v) {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    desc.set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function typeChar(el, ch) {
    // what a real keystroke produces: keydown → beforeinput → value → input → keyup
    const k = { key: ch, code: /\d/.test(ch) ? 'Digit' + ch : 'Key' + ch.toUpperCase(), bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', k));
    el.dispatchEvent(new InputEvent('beforeinput', { data: ch, inputType: 'insertText', bubbles: true, cancelable: true }));
    const proto = Object.getPrototypeOf(el);
    (Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')).set.call(el, ch);
    el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', k));
  }
  const groupOk = (els, code) => els.every((x, i) => x.value === (code[i] || ''));
  async function fill(f, code) {
    let els = f.group || [f.el];
    // the box may belong to a split group registered under another primary
    if (!f.group && groupOf.has(f.el)) { const g = fields.get(groupOf.get(f.el)); if (g && g.group) els = g.group; }
    if (els.length > 1) {
      els[0].focus();
      // 1) most OTP components distribute a pasted code themselves
      try {
        const dt = new DataTransfer(); dt.setData('text/plain', code); dt.setData('text', code);
        els[0].dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      } catch {}
      await sleep(120);
      // 2) otherwise type digit by digit, letting the component move focus between renders
      if (!groupOk(els, code)) {
        for (let i = 0; i < els.length; i++) {
          els[i].focus();
          if (els[i].value) { setValue(els[i], ''); await sleep(10); }
          typeChar(els[i], code[i] || '');
          await sleep(40);
        }
        await sleep(80);
      }
      // 3) last resort for stubborn controlled inputs
      if (!groupOk(els, code)) els.forEach((x, i) => { if (x.value !== code[i]) setValue(x, code[i] || ''); });
      els[els.length - 1].focus();
    } else {
      f.el.focus();
      setValue(f.el, code);
    }
    flash(els);
    if (settings.autoSubmit) setTimeout(() => {
      const last = els[els.length - 1];
      const form = last.form || last.closest('form');
      if (form && form.requestSubmit) { try { form.requestSubmit(); return; } catch {} }
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }, 250);
  }
  function flash(els) {
    for (const el of els) {
      const prev = el.style.boxShadow;
      el.style.transition = 'box-shadow .3s'; el.style.boxShadow = '0 0 0 3px rgba(52,199,89,.6)';
      setTimeout(() => { el.style.boxShadow = prev; }, 900);
    }
  }

  async function tryAuto(f) {
    if (!settings.autoFill || autoDone.has(f.el) || (!f.group && groupOf.has(f.el) && groupOf.get(f.el) !== f.el)) return;
    if ((f.group ? f.group.some(x => x.value) : f.el.value)) return;
    const d = await data();
    if (d.locked || !d.items) return;
    const bound = d.items.filter(i => i.bound && i.autofill && i.type !== 'hotp');
    let pinned = bound.filter(i => i.selectors.some(sel => safeMatch(f.el, sel)));
    let loose = bound.filter(i => !i.selectors.length);
    // several accounts on one site: narrow down to the one whose login was typed on the previous step
    if (d.login) {
      // a binding made for another login never fills in; legacy bindings without a login still may
      const byLogin = list => {
        const m = list.filter(i => i.loginMatch);
        return m.length ? m : list.filter(i => !i.logins.length);
      };
      pinned = byLogin(pinned); loose = byLogin(loose);
    }
    const pick = pinned.length === 1 ? pinned[0] : (!pinned.length && loose.length === 1 ? loose[0] : null);
    if (!pick) return;
    autoDone.add(f.el);
    // if the code is about to expire, wait for a fresh one
    if (pick.remaining !== null && pick.remaining <= 2) { setTimeout(() => { autoDone.delete(f.el); tryAuto(f); }, (pick.remaining + 0.3) * 1000); return; }
    await fill(f, pick.code);
    toast(`${t('code')} ${esc(pick.issuer || pick.account)} ${t('inserted_auto')}`, { undo: () => send('unbindSite', { id: pick.id, host: HOST }), undoLabel: t('unbind'), undoDone: t('unbound_no_auto') });
  }
  const safeMatch = (el, s) => { try { return el.matches(s); } catch { return false; } };

  /* ---------- chip ---------- */
  let chip, chipField, chipHover = false, dropOpen = false;
  function onFocus(f) {
    if (!settings.showChip) return;
    chipField = f;
    const s = ui();
    if (!chip) {
      chip = document.createElement('button');
      chip.className = 'chip'; chip.title = t('insert_2fa');
      chip.innerHTML = svg(ICON);
      chip.addEventListener('mouseenter', () => chipHover = true);
      chip.addEventListener('mouseleave', () => chipHover = false);
      chip.addEventListener('mousedown', e => e.preventDefault());
      chip.addEventListener('click', () => openDrop(chipField, 'fill'));
      s.appendChild(chip);
    }
    chip.hidden = false;
    placeChip();
  }
  function anchorRect(f) {
    const els = f.group || [f.el];
    const a = els[0].getBoundingClientRect(), b = els[els.length - 1].getBoundingClientRect();
    return { left: a.left, top: Math.min(a.top, b.top), right: b.right, bottom: Math.max(a.bottom, b.bottom), height: Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top) };
  }
  function placeChip() {
    if (!chip || chip.hidden || !chipField) return;
    const r = anchorRect(chipField);
    const size = Math.min(26, Math.max(18, r.height - 8));
    chip.style.width = chip.style.height = size + 'px';
    chip.style.top = (r.top + (r.height - size) / 2) + 'px';
    chip.style.left = (chipField.group ? r.right + 6 : r.right - size - 6) + 'px';
  }
  function hideChip() { if (chip) chip.hidden = true; }
  addEventListener('scroll', () => { placeChip(); placeDrop(); }, true);
  addEventListener('resize', () => { placeChip(); placeDrop(); });

  /* ---------- dropdown ---------- */
  let drop, dropField, dropTimer, lastItems = [];
  async function openDrop(f, mode) {
    const s = ui();
    closeDrop();
    dropField = f; dropOpen = true;
    drop = document.createElement('div');
    drop.className = 'drop';
    s.appendChild(drop);
    const outside = e => { if (!e.composedPath().includes(host)) closeDrop(); };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    drop._outside = outside;
    const keys = e => { if (e.key === 'Escape') closeDrop(); };
    document.addEventListener('keydown', keys, true); drop._keys = keys;
    let q = '';
    const draw = async (rebuild) => {
      if (!drop) return;
      if (rebuild) drop.innerHTML = '';
      const d = await data();
      if (!drop) return;
      if (d.locked) {
        drop.innerHTML = `<div class="hd">${svg(ICON)}<b>${t('locked')}</b></div><div class="empty">${t('unlock_to_insert')}</div><div class="ft"><button class="btn" data-open>${t('open')}</button></div>`;
        drop.querySelector('[data-open]').onclick = () => { send('openPopup'); closeDrop(); };
        return placeDrop();
      }
      const items = d.items || [];
      lastItems = items;
      if (!items.length) {
        drop.innerHTML = `<div class="hd">${svg(ICON)}<b>${t('no_accounts')}</b></div><div class="empty">${t('add_in_popup')}</div>`;
        return placeDrop();
      }
      const ql = q.toLowerCase();
      const list = items.filter(i => !ql || (i.issuer + ' ' + i.account).toLowerCase().includes(ql));
      const sug = list.filter(i => i.score > 0), rest = list.filter(i => i.score === 0);
      const row = i => `<button class="it" data-id="${i.id}">
          <span class="av" style="--h:${hue(i.issuer || i.account)}">${esc((i.issuer || i.account || '?')[0].toUpperCase())}</span>
          <span class="tx"><b>${esc(i.issuer || i.account)}${i.bound ? `<i class="lk" title="${esc(t('bound_badge'))}">${svg(LINK)}</i>` : ''}</b><small>${esc(i.issuer ? i.account : '')}${i.logins.length ? ' · ' + esc(t('login_as', i.logins.join(', '))) : ''}</small></span>
          ${i.bound ? `<span class="unb" data-unbind="${i.id}" title="${esc(t('unbind_from', HOST))}">${svg(LINK_OFF)}</span>` : ''}
          <span class="cd">${i.type === 'hotp' ? '⟳' : fmt(i.code)}</span>
          ${i.remaining != null ? `<span class="rm ${i.remaining <= 5 ? 'low' : ''}">${i.remaining}</span>` : ''}
        </button>`;
      const already = !!drop.querySelector('.q');
      const title = mode === 'bind' ? t('bind_field_to') : t('insert_code');
      const listHtml = (sug.length ? `<div class="sec">${t('for_host')} ${esc(HOST)}</div>` + sug.map(row).join('') : '')
        + (rest.length ? `<div class="sec">${sug.length ? t('other_accounts') : t('accounts')}</div>` + rest.map(row).join('') : '')
        + (!list.length ? `<div class="empty">${t('nothing_found')}</div>` : '');
      if (already) { drop.querySelector('.ls').innerHTML = listHtml; return; }
      drop.innerHTML = `<div class="hd">${svg(ICON)}<b>${title}</b><small>${esc(HOST)}</small></div>
        ${items.length > 4 ? `<input class="q" placeholder="${t('search_account')}" autocomplete="off">` : ''}
        <div class="ls">${listHtml}</div>`;
      const qi = drop.querySelector('.q');
      if (qi) { qi.oninput = () => { q = qi.value; draw(); }; }
      if (!drop._bound) drop._bound = true, drop.addEventListener('click', async e => {
        const ub = e.target.closest('[data-unbind]');
        if (ub) {
          e.stopPropagation();
          await send('unbindSite', { id: ub.dataset.unbind, host: HOST });
          toast(t('unbound_from') + esc(HOST));
          return draw(true);
        }
        const b = e.target.closest('.it'); if (!b) return;
        const id = b.dataset.id, fld = dropField;
        const item = lastItems.find(x => x.id === id) || {};
        closeDrop();
        const r = await send('codeFor', { id });
        if (r.code) await fill(fld, r.code);
        const sel = selectorFor(fld.group ? fld.group[0] : fld.el);
        const access = await send('hostAccess', { host: HOST });
        if (mode === 'bind') {
          await send('bindSite', { id, host: HOST, selector: sel });
          if (!access.granted) send('requestHostAccess', { host: HOST });
          toast(t('field_bound'), { undo: () => send('unbindSite', { id, host: HOST, selector: sel }) });
        } else if (!(item.bound && item.selectors.some(x => safeMatch(fld.group ? fld.group[0] : fld.el, x)) && access.granted)) {
          // with site access the prompt waits for a successful sign-in (works across reloads);
          // without it the script won't run on the next page, so ask right away
          if (access.granted) watchLoginSuccess(fld, item, sel);
          else askBind(fld, item, sel, false, true);
        }
      });
      placeDrop();
    };
    await draw();
    dropTimer = setInterval(draw, 1000);
  }
  function placeDrop() {
    if (!drop || !dropField) return;
    const r = anchorRect(dropField);
    const w = 320, h = drop.offsetHeight || 260;
    let top = r.bottom + 6;
    if (top + h > innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
    drop.style.top = Math.max(8, top) + 'px';
    drop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  }
  function closeDrop() {
    clearInterval(dropTimer);
    if (drop) { document.removeEventListener('mousedown', drop._outside, true); document.removeEventListener('keydown', drop._keys, true); drop.remove(); }
    drop = null; dropOpen = false;
  }
  const fmt = c => !c ? '' : c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c.length === 8 ? c.slice(0, 4) + ' ' + c.slice(4) : c;
  const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

  /* ---------- toast (optionally with "Відв’язати"/undo action) ---------- */
  function toast(html, opts = {}) {
    const s = ui();
    s.querySelectorAll('.toast').forEach(x => x.remove());
    const el = document.createElement('div'); el.className = 'toast';
    el.innerHTML = svg(ICON) + `<span>${html}</span>` + (opts.undo ? `<button class="tb">${opts.undoLabel || t('cancel')}</button>` : '');
    s.appendChild(el);
    if (opts.undo) {
      el.style.pointerEvents = 'auto';
      el.querySelector('.tb').onclick = async () => { el.remove(); await opts.undo(); toast(opts.undoDone || t('unbound')); };
    }
    requestAnimationFrame(() => el.classList.add('in'));
    setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, opts.ms || (opts.undo ? 6000 : 2400));
  }

  function renameCard(r) {
    const s = ui();
    const nm = (i, a) => esc(i ? `${i} · ${a}` : a);
    const c = document.createElement('div'); c.className = 'card';
    c.innerHTML = `<div class="hd">${svg(ICON)}<b>${t('key_exists_title')}</b></div>
      <p class="pp">${t('rename_q')}</p>
      <ul>${r.renames.map(x => `<li><small>${nm(x.oldIssuer, x.oldAccount)}</small><b>→ ${nm(x.issuer, x.account)}</b></li>`).join('')}</ul>
      <div class="row"><button class="btn t" data-x>${t('keep_old')}</button><button class="btn" data-ren>${t('update_name')}</button></div>`;
    s.appendChild(c);
    requestAnimationFrame(() => c.classList.add('in'));
    c.querySelector('[data-x]').onclick = () => c.remove();
    c.querySelector('[data-ren]').onclick = async () => { const x = await send('confirmRenames', { token: r.renameToken }); c.remove(); toast(x.error ? esc(x.error) : t('name_updated')); };
  }

  /* ---------- ask to link the field only after a successful sign-in ----------
     Success = the code field disappears / is hidden, or the page navigates away.
     A full page reload is covered by a pending record kept by the service worker for this tab. */
  function watchLoginSuccess(fld, item, sel) {
    const els = fld.group || [fld.el];
    const startHref = location.href;
    send('setPendingBind', { id: item.id, host: HOST, selector: sel, issuer: item.issuer, account: item.account });
    const started = Date.now();
    const iv = setInterval(async () => {
      const gone = els.every(x => !x.isConnected || !visible(x));
      const moved = location.href !== startHref;
      if (gone || moved) {
        clearInterval(iv);
        const r = await send('takePendingBind', { host: HOST });
        if (r.pending) askBind(null, r.pending, r.pending.selector, true);
      } else if (Date.now() - started > 3 * 60 * 1000) {
        clearInterval(iv); send('dropPendingBind');
      }
    }, 500);
  }
  if (isTop) setTimeout(async () => {
    const r = await send('takePendingBind', { host: HOST });
    if (r.pending) askBind(null, r.pending, r.pending.selector, true);
  }, 800);

  /* ---------- "bind this field?" prompt ---------- */
  function askBind(fld, item, sel, afterLogin, needGrant) {
    const s = ui();
    s.querySelectorAll('.ask').forEach(x => x.remove());
    const c = document.createElement('div'); c.className = 'ask';
    c.innerHTML = `<div class="hd">${svg(LINK)}<b>${afterLogin ? t('bind_after_login') : t('bind_q')}</b></div>
      <p><b>${esc(item.issuer || item.account || t('account'))}</b>${item.issuer && item.account ? ' · ' + esc(item.account) : ''} ${t('on_host')} ${esc(HOST)}.<br>${t('next_time_auto')}</p>
      <div class="row"><button class="btn t" data-no>${t('not_now')}</button><button class="btn" data-yes>${needGrant ? t('link_and_allow') : t('bind')}</button></div>`;
    s.appendChild(c);
    if (fld && fld.el.isConnected) {
      const r = anchorRect(fld);
      const top = r.bottom + 8 + 150 > innerHeight ? r.top - 150 - 8 : r.bottom + 8;
      c.style.top = Math.max(8, top) + 'px';
      c.style.left = Math.max(8, Math.min(r.left, innerWidth - 308)) + 'px';
    } else { c.style.top = '16px'; c.style.right = '16px'; }
    requestAnimationFrame(() => c.classList.add('in'));
    const close = () => { c.classList.remove('in'); setTimeout(() => c.remove(), 200); clearTimeout(timer); };
    const timer = setTimeout(close, 30000);
    c.querySelector('[data-no]').onclick = close;
    c.querySelector('[data-yes]').onclick = async () => {
      close();
      await send('bindSite', { id: item.id, host: HOST, selector: sel });
      if (needGrant) send('requestHostAccess', { host: HOST });
      toast(t('bound_auto'), { undo: () => send('unbindSite', { id: item.id, host: HOST, selector: sel }), undoLabel: t('unbind') });
    };
  }

  /* ---------- context menu & hotkey ---------- */
  let lastRight = null;
  document.addEventListener('contextmenu', e => { lastRight = e.composedPath()[0]; }, true);
  function fieldFor(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return null;
    for (const f of fields.values()) if ((f.group || [f.el]).includes(el)) return f;
    const group = splitGroup(el);
    if (group) group.forEach(x => groupOf.set(x, group[0]));
    const f = { el: group ? group[0] : el, group };
    fields.set(f.el, f);
    return f;
  }

  /* ---------- region selection for QR ---------- */
  function regionStart() {
    if (!isTop) return;
    closeDrop(); hideChip();
    const s = ui();
    const ov = document.createElement('div');
    ov.className = 'ov';
    ov.innerHTML = `<div class="sel"></div><div class="hint">${svg('M17 15h2V7c0-1.1-.9-2-2-2H9v2h8v8zM7 17V1H5v4H1v2h4v10c0 1.1.9 2 2 2h10v4h2v-4h4v-2H7z')}${t('select_qr')} <span><kbd>Enter</kbd> ${t('whole_screen')} <kbd>Esc</kbd> ${t('cancel_lc')}</span></div>`;
    s.appendChild(ov);
    const sel = ov.querySelector('.sel');
    let x0, y0, dragging = false;
    const finish = async rect => {
      cleanup();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))));
      const res = await send('regionSelected', { rect: rect && { ...rect, dpr: devicePixelRatio } });
      if (res.error) return resultCard({ error: res.error });
      resultCard(res);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); cleanup(); }
      if (e.key === 'Enter') { e.preventDefault(); finish(null); }
    };
    const cleanup = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('mousedown', e => { e.preventDefault(); dragging = true; x0 = e.clientX; y0 = e.clientY; sel.style.display = 'block'; upd(e); });
    ov.addEventListener('mousemove', e => dragging && upd(e));
    ov.addEventListener('mouseup', e => {
      if (!dragging) return; dragging = false;
      const r = rectOf(e);
      if (r.w < 12 || r.h < 12) { sel.style.display = 'none'; return; }
      finish(r);
    });
    function rectOf(e) { return { x: Math.min(x0, e.clientX), y: Math.min(y0, e.clientY), w: Math.abs(e.clientX - x0), h: Math.abs(e.clientY - y0) }; }
    function upd(e) { const r = rectOf(e); Object.assign(sel.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); ov.classList.add('active'); }
  }
  function resultCard(res) {
    const s = ui();
    s.querySelectorAll('.card').forEach(c => c.remove());
    const c = document.createElement('div'); c.className = 'card';
    if (res.error) {
      c.innerHTML = `<div class="hd err">${svg(ICON)}<b>${esc(res.error)}</b></div><div class="row"><button class="btn t" data-x>${t('close')}</button><button class="btn" data-retry>${t('again')}</button></div>`;
    } else {
      c.innerHTML = `<div class="hd">${svg(ICON)}<b>${res.preview.length > 1 ? t('accounts_found_sp') + res.preview.length : t('found_2fa')}</b></div>
        <ul>${res.preview.map(a => `<li><b>${esc(a.issuer || a.account)}</b><small>${esc(a.issuer ? a.account : '')}</small></li>`).join('')}</ul>
        <div class="row"><button class="btn t" data-x>${t('cancel')}</button><button class="btn" data-ok>${t('add')}</button></div>`;
    }
    s.appendChild(c);
    requestAnimationFrame(() => c.classList.add('in'));
    c.addEventListener('click', async e => {
      if (e.target.closest('[data-x]')) c.remove();
      if (e.target.closest('[data-retry]')) { c.remove(); regionStart(); }
      if (e.target.closest('[data-ok]')) {
        const r = await send('confirmPending', { token: res.token });
        c.remove();
        if (r.renames && r.renames.length) return renameCard(r);
        toast(r.error ? esc(r.error) : r.added ? `${t('added')} ${r.added}${t('codes_in_popup')}` : t('this_exists'));
      }
    });
  }

  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.type === 'ping') { reply({ ok: true }); return; }
    if (m.type === 'regionStart') { regionStart(); reply({ ok: true }); return; }
    if (m.type === 'pickerFill' || m.type === 'pickerBind') {
      // the script may have been injected right after the right-click (activeTab), so the
      // contextmenu event was missed: fall back to the focused field, then to any detected code field
      let f = fieldFor(lastRight) || fieldFor(document.activeElement);
      if (!f) { scan(); f = [...fields.values()].find(x => visible(x.el)); }
      if (f) openDrop(f, m.type === 'pickerBind' ? 'bind' : 'fill');
      else if (isTop) toast(t('no_field'));
      return;
    }
    if (m.type === 'hotkeyFill') {
      if (!document.hasFocus()) return;
      let f = fieldFor(document.activeElement);
      if (!f) { scan(); f = [...fields.values()].find(x => visible(x.el)); }
      if (!f) return isTop && toast(t('no_field'));
      data().then(d => {
        const best = (d.items || []).filter(i => i.type !== 'hotp' && i.score >= 60);
        if (best.length === 1 && !d.locked) { fill(f, best[0].code); toast(`${t('code')} ${esc(best[0].issuer || best[0].account)} ${t('inserted')}`); }
        else openDrop(f, 'fill');
      });
    }
  });

  /* ---------- styles (shadow DOM, Material 3 + macOS) ---------- */
  const CSS_TEXT = `
  :host { --seed:#0B57D0;
    --p: oklch(from var(--seed) 0.52 clamp(0.09, c, 0.19) h); --op:#fff;
    --pc: oklch(from var(--seed) 0.92 0.05 h); --opc: oklch(from var(--seed) 0.3 0.1 h);
    --sf: oklch(from var(--seed) 0.985 0.006 h / .86); --sc: oklch(from var(--seed) 0.95 0.012 h);
    --on: oklch(from var(--seed) 0.22 0.012 h); --onv: oklch(from var(--seed) 0.46 0.02 h);
    --ol: oklch(from var(--seed) 0.86 0.015 h); --err:#ba1a1a;
    --f: -apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, "Segoe UI", Roboto, sans-serif; }
  :host([data-theme=dark]) {
    --p: oklch(from var(--seed) 0.8 clamp(0.07, c, 0.14) h); --op: oklch(from var(--seed) 0.28 0.08 h);
    --pc: oklch(from var(--seed) 0.36 0.08 h); --opc: oklch(from var(--seed) 0.92 0.05 h);
    --sf: oklch(from var(--seed) 0.2 0.01 h / .86); --sc: oklch(from var(--seed) 0.27 0.014 h);
    --on: oklch(from var(--seed) 0.93 0.008 h); --onv: oklch(from var(--seed) 0.76 0.015 h);
    --ol: oklch(from var(--seed) 0.34 0.015 h); --err:#ffb4ab; }
  * { box-sizing: border-box; font-family: var(--f); }
  svg { width: 18px; height: 18px; fill: currentColor; flex: none; }
  .chip { position: fixed; border: 0; border-radius: 50%; padding: 0; display: grid; place-items: center; cursor: pointer;
    background: var(--p); color: var(--op); box-shadow: 0 1px 3px rgb(0 0 0 / .25); transition: transform .15s; }
  .chip:hover { transform: scale(1.1); } .chip svg { width: 62%; height: 62%; }
  .drop, .card { position: fixed; width: 320px; color: var(--on); background: var(--sf); backdrop-filter: saturate(180%) blur(24px);
    border-radius: 14px; box-shadow: 0 10px 30px rgb(0 0 0 / .2), 0 0 0 .5px rgb(0 0 0 / .15); font-size: 13px; overflow: hidden; animation: pop .16s cubic-bezier(.2,0,0,1); }
  @keyframes pop { from { opacity: 0; transform: translateY(-4px) scale(.98); } }
  .hd { display: flex; align-items: center; gap: 8px; padding: 12px 14px 8px; color: var(--p); }
  .hd b { color: var(--on); font-weight: 600; flex: 1; } .hd small { color: var(--onv); font-size: 11px; }
  .hd.err, .hd.err b { color: var(--err); }
  .q { margin: 0 10px 6px; width: calc(100% - 20px); height: 32px; border-radius: 10px; border: 1px solid var(--ol); background: var(--sc); color: var(--on); padding: 0 10px; outline: none; font-size: 13px; }
  .q:focus { border-color: var(--p); }
  .ls { max-height: 280px; overflow: auto; padding: 0 6px 6px; }
  .sec { font-size: 11px; font-weight: 600; color: var(--p); padding: 8px 8px 4px; }
  .it { width: 100%; display: flex; align-items: center; gap: 10px; padding: 7px 8px; border: 0; background: none; border-radius: 10px; cursor: pointer; color: var(--on); text-align: left; }
  .it:hover { background: color-mix(in oklab, var(--p) 12%, transparent); }
  .av { width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: 13px; flex: none;
    background: oklch(0.9 0.06 var(--h)); color: oklch(0.36 0.11 var(--h)); }
  :host([data-theme=dark]) .av { background: oklch(0.36 0.07 var(--h)); color: oklch(0.9 0.06 var(--h)); }
  .tx { flex: 1; min-width: 0; } .tx b { display: block; font-weight: 600; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tx em { font-style: normal; font-weight: 500; font-size: 10px; color: var(--opc); background: var(--pc); padding: 0 5px; border-radius: 5px; margin-left: 4px; }
  .tx small { display: block; color: var(--onv); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cd { font-size: 16px; font-weight: 500; color: var(--p); font-variant-numeric: tabular-nums; letter-spacing: .02em; }
  .rm { font-size: 10px; color: var(--onv); width: 16px; text-align: right; font-variant-numeric: tabular-nums; } .rm.low { color: var(--err); }
  .empty { padding: 6px 16px 14px; color: var(--onv); }
  .ft { display: flex; align-items: center; gap: 8px; padding: 9px 14px; border-top: 1px solid var(--ol); font-size: 11.5px; color: var(--onv); cursor: pointer; }
  .ft input { accent-color: var(--p); margin: 0; }
  .btn { height: 32px; padding: 0 16px; border-radius: 16px; border: 0; background: var(--p); color: var(--op); font-weight: 600; cursor: pointer; font-size: 12.5px; }
  .btn.t { background: transparent; color: var(--p); }
  .card { top: 16px; right: 16px; transform: translateY(-10px); opacity: 0; transition: all .25s cubic-bezier(.2,0,0,1); padding-bottom: 12px; }
  .card.in { transform: none; opacity: 1; }
  .card ul { list-style: none; margin: 0; padding: 0 14px; max-height: 200px; overflow: auto; }
  .card li { padding: 5px 0; } .card li + li { border-top: 1px solid var(--ol); } .card li small { display: block; color: var(--onv); }
  .row { display: flex; justify-content: flex-end; gap: 6px; padding: 10px 12px 0; }
  .toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 16px); opacity: 0; display: flex; gap: 8px; align-items: center;
    background: var(--on); color: var(--sc); padding: 10px 16px; border-radius: 10px; font-size: 13px; font-weight: 500; box-shadow: 0 6px 20px rgb(0 0 0 / .25);
    transition: all .25s cubic-bezier(.2,0,0,1); width: max-content; max-width: min(520px, calc(100vw - 32px)); line-height: 1.35; pointer-events: none; }
  .toast .tb { pointer-events: auto; margin-left: 6px; border: 0; background: none; color: var(--pc); font-weight: 700; cursor: pointer; font-size: 13px; padding: 2px 4px; border-radius: 6px; }
  .toast .tb:hover { background: rgb(255 255 255 / .12); }
  .unb { width: 26px; height: 26px; border-radius: 50%; display: none; place-items: center; color: var(--onv); flex: none; }
  .it:hover .unb { display: grid; } .it:hover .rm { display: none; }
  .tx b { display: flex !important; align-items: center; gap: 4px; } .lk { display: inline-grid; color: var(--p); } .lk svg { width: 14px; height: 14px; }
  .unb:hover { background: color-mix(in oklab, var(--err) 14%, transparent); color: var(--err); }
  .unb svg { width: 16px; height: 16px; }
  .ask { position: fixed; width: 300px; color: var(--on); background: var(--sf); backdrop-filter: saturate(180%) blur(24px); border-radius: 14px;
    box-shadow: 0 10px 30px rgb(0 0 0 / .2), 0 0 0 .5px rgb(0 0 0 / .15); font-size: 13px; padding-bottom: 12px; opacity: 0; transform: translateY(-4px); transition: all .2s cubic-bezier(.2,0,0,1); }
  .ask.in { opacity: 1; transform: none; }
  .card .pp { margin: 0 0 6px; padding: 0 14px; color: var(--onv); }
  .ask p { margin: 0; padding: 0 14px; color: var(--onv); line-height: 1.45; } .ask p b { color: var(--on); }
  .toast.in { opacity: 1; transform: translate(-50%, 0); } .toast svg { color: var(--pc); }
  .ov { position: fixed; inset: 0; width: 100vw; height: 100vh; cursor: crosshair; background: rgb(0 0 0 / .35); }
  .ov.active { background: transparent; }
  .sel { position: fixed; display: none; border: 2px solid var(--p); border-radius: 6px; box-shadow: 0 0 0 9999px rgb(0 0 0 / .4); pointer-events: none; }
  .hint { position: fixed; top: 18px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; background: var(--sf);
    backdrop-filter: blur(20px); color: var(--on); padding: 10px 16px; border-radius: 12px; font-weight: 600; box-shadow: 0 6px 20px rgb(0 0 0 / .25); pointer-events: none; white-space: nowrap; }
  .hint svg { color: var(--p); } .hint span { font-weight: 400; color: var(--onv); font-size: 12px; margin-left: 6px; }
  kbd { font: 600 11px var(--f); border: 1px solid var(--ol); border-radius: 5px; padding: 0 5px; }
  `;

  scanSoon();
})();
