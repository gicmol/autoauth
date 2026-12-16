/* OTP core: base32, HOTP/TOTP (RFC 4226 / 6238), otpauth:// and Google Authenticator export parsing.
   Classic script: attaches `OTP` to the global scope (works in service worker, pages and content scripts). */
(function (root) {
  const t = (...a) => (typeof root.t === 'function' ? root.t(...a) : a[0]);
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

  function cleanSecret(s) {
    return String(s || '').toUpperCase().replace(/[\s\-_=]/g, '')
      .replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B');
  }

  function base32Decode(input) {
    const s = cleanSecret(input);
    if (!s.length) throw new Error(t('empty_key'));
    let bits = 0, value = 0;
    const out = [];
    for (const ch of s) {
      const idx = B32.indexOf(ch);
      if (idx < 0) throw new Error(t('bad_key_char') + ch);
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    return new Uint8Array(out);
  }

  function base32Encode(bytes) {
    let bits = 0, value = 0, out = '';
    for (const b of bytes) {
      value = (value << 8) | b; bits += 8;
      while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
  }

  function isValidSecret(s) {
    try { return base32Decode(s).length >= 5; } catch { return false; }
  }

  const ALG = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' };
  const keyCache = new Map();

  async function hmacKey(secret, algorithm) {
    const k = algorithm + ':' + secret;
    if (keyCache.has(k)) return keyCache.get(k);
    const key = await crypto.subtle.importKey('raw', base32Decode(secret),
      { name: 'HMAC', hash: ALG[algorithm] || 'SHA-1' }, false, ['sign']);
    keyCache.set(k, key);
    return key;
  }

  async function hotp(secret, counter, { digits = 6, algorithm = 'SHA1' } = {}) {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, Math.floor(counter / 0x100000000));
    view.setUint32(4, counter >>> 0);
    const key = await hmacKey(secret, algorithm);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
    const off = mac[mac.length - 1] & 0x0f;
    const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
    return String(bin % 10 ** digits).padStart(digits, '0');
  }

  const STEAM = '23456789BCDFGHJKMNPQRTVWXY';
  async function steamCode(secret, counter) {
    const buf = new ArrayBuffer(8); const v = new DataView(buf);
    v.setUint32(0, Math.floor(counter / 0x100000000)); v.setUint32(4, counter >>> 0);
    const key = await hmacKey(secret, 'SHA1');
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
    const off = mac[19] & 0x0f;
    let bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
    let out = '';
    for (let i = 0; i < 5; i++) { out += STEAM[bin % STEAM.length]; bin = Math.floor(bin / STEAM.length); }
    return out;
  }

  function hexToBase32(hex) {
    const h = String(hex).replace(/[^0-9a-f]/gi, '');
    const bytes = new Uint8Array(h.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.substr(i * 2, 2), 16);
    return base32Encode(bytes);
  }
  const isHex = s => /^[0-9a-f]+$/i.test(String(s).replace(/\s/g, '')) && String(s).replace(/\s/g, '').length % 2 === 0 && String(s).replace(/\s/g, '').length >= 20;

  async function generate(acc, now = Date.now()) {
    if (acc.type === 'steam') {
      const t = Math.floor(now / 1000);
      return { code: await steamCode(acc.secret, Math.floor(t / 30)), remaining: 30 - (t % 30), period: 30 };
    }
    if (acc.type === 'hotp') {
      return { code: await hotp(acc.secret, acc.counter || 0, acc), remaining: null, period: null };
    }
    const period = acc.period || 30;
    const t = Math.floor(now / 1000);
    const counter = Math.floor(t / period);
    return {
      code: await hotp(acc.secret, counter, acc),
      remaining: period - (t % period),
      period,
    };
  }

  function parseOtpauth(uri) {
    const u = new URL(uri);
    if (u.protocol !== 'otpauth:') throw new Error(t('not_otpauth'));
    const type = u.hostname.toLowerCase() || u.pathname.replace(/^\/\//, '').split('/')[0];
    let label = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    if (!u.hostname) label = label.split('/').slice(1).join('/');
    const p = u.searchParams;
    let issuer = p.get('issuer') || '';
    let account = label;
    const ci = label.indexOf(':');
    if (ci >= 0) {
      const li = label.slice(0, ci).trim();
      account = label.slice(ci + 1).trim();
      if (!issuer) issuer = li;
    }
    const secret = cleanSecret(p.get('secret'));
    if (!isValidSecret(secret)) throw new Error(t('qr_no_secret'));
    const steam = type === 'steam' || (p.get('encoder') || '').toLowerCase() === 'steam';
    return normalize({
      type: steam ? 'steam' : type === 'hotp' ? 'hotp' : 'totp',
      issuer, account, secret,
      algorithm: (p.get('algorithm') || 'SHA1').toUpperCase().replace('-', ''),
      digits: parseInt(p.get('digits') || '6', 10),
      period: parseInt(p.get('period') || '30', 10),
      counter: parseInt(p.get('counter') || '0', 10),
    });
  }

  /* Minimal protobuf reader for Google Authenticator "Export accounts" QR (otpauth-migration://offline?data=...) */
  function readVarint(b, pos) {
    let result = 0, shift = 0, byte;
    do {
      byte = b[pos.i++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return result;
  }
  function readFields(b) {
    const pos = { i: 0 }, fields = [];
    while (pos.i < b.length) {
      const tag = readVarint(b, pos);
      const no = Math.floor(tag / 8), wt = tag & 7;
      if (wt === 0) fields.push([no, readVarint(b, pos)]);
      else if (wt === 2) { const len = readVarint(b, pos); fields.push([no, b.slice(pos.i, pos.i + len)]); pos.i += len; }
      else if (wt === 1) pos.i += 8;
      else if (wt === 5) pos.i += 4;
      else throw new Error(t('export_corrupt'));
    }
    return fields;
  }
  function parseMigration(uri) {
    const u = new URL(uri);
    let data = u.searchParams.get('data');
    if (!data) throw new Error(t('export_empty'));
    data = data.replace(/-/g, '+').replace(/_/g, '/').replace(/ /g, '+');
    const bin = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const dec = new TextDecoder();
    const out = [];
    for (const [no, val] of readFields(bin)) {
      if (no !== 1) continue;
      const a = { type: 'totp', algorithm: 'SHA1', digits: 6, period: 30, counter: 0, issuer: '', account: '' };
      for (const [f, v] of readFields(val)) {
        if (f === 1) a.secret = base32Encode(v);
        else if (f === 2) a.account = dec.decode(v);
        else if (f === 3) a.issuer = dec.decode(v);
        else if (f === 4) a.algorithm = ({ 2: 'SHA256', 3: 'SHA512' })[v] || 'SHA1';
        else if (f === 5) a.digits = v === 2 ? 8 : 6;
        else if (f === 6) a.type = v === 1 ? 'hotp' : 'totp';
        else if (f === 7) a.counter = v;
      }
      if (a.account.includes(':') && !a.issuer) {
        const [i, ...r] = a.account.split(':'); a.issuer = i; a.account = r.join(':');
      } else if (a.issuer && a.account.startsWith(a.issuer + ':')) {
        a.account = a.account.slice(a.issuer.length + 1);
      }
      out.push(normalize(a));
    }
    if (!out.length) throw new Error(t('export_no_accounts'));
    return out;
  }

  /* Accepts any QR text and returns an array of accounts */
  function parseAny(text) {
    const s = String(text || '').trim();
    if (/^otpauth-migration:/i.test(s)) return parseMigration(s);
    if (/^otpauth:/i.test(s)) return [parseOtpauth(s)];
    throw new Error(t('qr_not_2fa'));
  }

  function normalize(a) {
    let type = ['hotp', 'steam', 'battle'].includes(a.type) ? a.type : 'totp';
    let secret = a.secret;
    // Blizzard / Battle.net: hex secret, 8 digits, SHA1, 30 s
    if (a.encoding === 'hex' && isHex(secret)) secret = hexToBase32(secret);
    if (type === 'battle') { a.digits = 8; a.algorithm = 'SHA1'; a.period = 30; }
    if (type === 'steam') { a.digits = 5; a.algorithm = 'SHA1'; a.period = 30; }
    return {
      id: a.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())),
      type,
      issuer: (a.issuer || '').trim(),
      account: (a.account || '').trim(),
      secret: cleanSecret(secret),
      algorithm: ['SHA1', 'SHA256', 'SHA512'].includes(a.algorithm) ? a.algorithm : 'SHA1',
      digits: [5, 6, 7, 8].includes(+a.digits) ? +a.digits : 6,
      period: +a.period > 0 ? +a.period : 30,
      counter: +a.counter || 0,
      sites: Array.isArray(a.sites) ? a.sites : [],
      autofill: a.autofill !== false,
      created: a.created || Date.now(),
    };
  }

  /* Backups: our JSON, authenticator.cc JSON (object keyed by hash or array), plain text with otpauth:// lines */
  function parseBackup(text) {
    const out = [];
    const src = String(text).trim();
    if (src.startsWith('{') || src.startsWith('[')) {
      const j = JSON.parse(src);
      if (j.encrypted || (j.key && j.enc)) throw new Error(t('backup_encrypted'));
      const list = Array.isArray(j) ? j : Array.isArray(j.accounts) ? j.accounts : Object.values(j).filter(v => v && typeof v === 'object');
      for (const e of list) {
        if (!e || !e.secret) continue;
        const tp = String(e.type || '').toLowerCase();
        // authenticator.cc types: totp, hotp, battle (base32, 8 digits), steam, hex (totp, hex secret), hhex (hotp, hex secret)
        const type = tp.includes('steam') ? 'steam' : tp.includes('battle') || tp.includes('blizzard') ? 'battle' : (tp.includes('hotp') || tp === 'hhex') ? 'hotp' : 'totp';
        out.push(normalize({
          type, secret: e.secret, encoding: (tp === 'hex' || tp === 'hhex') ? 'hex' : undefined,
          issuer: e.issuer || '', account: e.account || e.name || e.label || '',
          algorithm: (e.algorithm || 'SHA1').toUpperCase().replace('-', ''),
          digits: e.digits, period: e.period, counter: e.counter, sites: e.sites, autofill: e.autofill,
        }));
      }
    } else {
      for (const line of src.split(/\r?\n/)) {
        const l = line.trim();
        if (/^otpauth(-migration)?:/i.test(l)) { try { out.push(...parseAny(l)); } catch {} }
      }
    }
    if (!out.length) throw new Error(t('file_no_accounts'));
    return out;
  }

  function toOtpauth(a) {
    const label = encodeURIComponent((a.issuer ? a.issuer + ':' : '') + a.account);
    const p = new URLSearchParams({ secret: a.secret, algorithm: a.algorithm, digits: a.digits });
    if (a.issuer) p.set('issuer', a.issuer);
    if (a.type === 'hotp') p.set('counter', a.counter); else p.set('period', a.period);
    if (a.type === 'steam') p.set('encoder', 'steam');
    return `otpauth://${a.type === 'hotp' ? 'hotp' : 'totp'}/${label}?${p}`;
  }

  root.OTP = { base32Decode, base32Encode, cleanSecret, isValidSecret, hotp, generate, parseOtpauth, parseMigration, parseAny, parseBackup, normalize, toOtpauth, hexToBase32, isHex };
})(typeof self !== 'undefined' ? self : globalThis);
