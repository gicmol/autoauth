applyI18n();
const $ = s => document.querySelector(s);
const send = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
$('.drop .ic').innerHTML = icon('image');

let stream = null, raf = 0, paused = false;
const seen = new Set();

function setTab(tab) {
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === tab));
  $('#camera').hidden = tab !== 'camera'; $('#file').hidden = tab !== 'file';
  location.hash = tab; $('#out').innerHTML = '';
  if (tab === 'camera') startCam(); else stopCam();
}
$('#tabs').onclick = e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.v); };

/* ---------- result panel ---------- */
function showResult(list, onAdded) {
  paused = true;
  $('#out').innerHTML = `<div class="result"><b>${list.length > 1 ? t('accounts_found_sp') + list.length : t('account_found')}</b>
    <ul>${list.map(a => `<li>${icon('key')}<div><b>${esc(a.issuer || a.account)}</b><small>${esc(a.issuer ? a.account : '')}${a.type !== 'totp' ? ' · ' + a.type.toUpperCase() : ''}</small></div></li>`).join('')}</ul>
    <div class="row"><button class="btn btn-text" id="rc">${t('cancel')}</button><button class="btn btn-filled" id="ra">${icon('add')}${t('add')}</button></div></div>`;
  $('#rc').onclick = () => { $('#out').innerHTML = ''; paused = false; };
  $('#ra').onclick = async () => {
    const r = await send('addAccounts', { accounts: list });
    done(r); onAdded && onAdded();
  };
}
function done(r) {
  if (r.error) return showError(r.error);
  if (r.renames && r.renames.length) {
    const nm = (i, a) => esc(i ? `${i} · ${a}` : a);
    $('#out').innerHTML = `<div class="result"><b>${t('key_exists_title')}</b><span>${t('rename_q')}</span>
      <ul>${r.renames.map(x => `<li><div><small>${nm(x.oldIssuer, x.oldAccount)}</small><b>→ ${nm(x.issuer, x.account)}</b></div></li>`).join('')}</ul>
      <div class="row"><button class="btn btn-text" id="keep">${t('keep_old')}</button><button class="btn btn-filled" id="ren">${t('update_name')}</button></div></div>`;
    const next = extra => done({ ...r, renames: [], ...extra });
    $('#keep').onclick = () => next({});
    $('#ren').onclick = async () => { const x = await send('confirmRenames', { token: r.renameToken }); next({ renamed: x.renamed }); };
    return;
  }
  $('#out').innerHTML = `<div class="result"><b>${icon('check')} ${r.renamed ? t('name_updated') : r.added ? t('added_sp') + r.added : t('these_exist')}${r.skipped ? ` ${t('skipped')} ${r.skipped}` : ''}</b>
    <span>${t('codes_in_toolbar')}</span>
    <div class="row"><button class="btn btn-text" id="more">${t('scan_more')}</button><button class="btn btn-filled" id="cl">${t('close_tab')}</button></div></div>`;
  $('#more').onclick = () => { $('#out').innerHTML = ''; paused = false; };
  $('#cl').onclick = () => window.close();
}
function showError(m) {
  $('#out').innerHTML = `<div class="result err"><b>${esc(m)}</b></div>`;
}

function decode(source, w, h) {
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const cw = Math.round(w * scale), ch = Math.round(h * scale);
  const c = new OffscreenCanvas(cw, ch), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(source, 0, 0, cw, ch);
  const r = jsQR(ctx.getImageData(0, 0, cw, ch).data, cw, ch, { inversionAttempts: 'attemptBoth' });
  return r && r.data;
}

/* ---------- camera ---------- */
/* Shaky hands: high-res capture, native BarcodeDetector (macOS), several jsQR passes per frame
   (center crop at full resolution, wider crops, contrast boost) and a burst "snapshot" mode. */
let detector = null;
(async () => {
  try {
    if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code'))
      detector = new BarcodeDetector({ formats: ['qr_code'] });
  } catch {}
})();

const work = new OffscreenCanvas(1, 1);
const wctx = work.getContext('2d', { willReadFrequently: true });
function jsqrPass(src, sw0, sh0, crop, maxSide, filter) {
  const side = Math.min(sw0, sh0) * crop;
  const sw = crop >= 1 ? sw0 : side, sh = crop >= 1 ? sh0 : side;
  const sx = (sw0 - sw) / 2, sy = (sh0 - sh) / 2;
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.round(sw * k), h = Math.round(sh * k);
  work.width = w; work.height = h;
  wctx.filter = filter || 'none';
  wctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  wctx.filter = 'none';
  const r = jsQR(wctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
  return r && r.data;
}
// strategies are cycled frame by frame so each frame stays fast
const PASSES = [
  [0.6, 900, null],                                   // QR inside the viewfinder, near-native pixels
  [0.85, 1000, 'grayscale(1) contrast(1.8)'],         // glare / low contrast phone screens
  [1, 1100, null],                                    // QR anywhere in frame
  [0.45, 700, 'grayscale(1) contrast(2.2) brightness(1.1)'], // QR held far away
];
let passIdx = 0, busy = false;

/* sharpness of the viewfinder area: mean absolute gradient on a small grayscale copy */
const sharpC = new OffscreenCanvas(128, 128);
const sctx = sharpC.getContext('2d', { willReadFrequently: true });
function sharpness(src, w, h) {
  const side = Math.min(w, h) * 0.6;
  sctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 128, 128);
  const d = sctx.getImageData(0, 0, 128, 128).data;
  let sum = 0;
  for (let y = 0; y < 127; y++) for (let x = 0; x < 127; x++) {
    const i = (y * 128 + x) * 4;
    sum += Math.abs(d[i + 1] - d[i + 5]) + Math.abs(d[i + 1] - d[i + 513]);
  }
  return sum / (127 * 127);
}
const recent = [];
function isSharpFrame(v) {
  recent.push(v); if (recent.length > 30) recent.shift();
  if (recent.length < 6) return true;
  const sorted = [...recent].sort((a, b) => a - b);
  return v >= sorted[Math.floor(sorted.length * 0.75)];
}

async function detectFrame(src, w, h, all = false) {
  if (detector) {
    try { const r = await detector.detect(src); if (r.length) return r[0].rawValue; } catch {}
  }
  const list = all ? PASSES : [PASSES[passIdx++ % PASSES.length]];
  for (const [c, m, f] of list) { const r = jsqrPass(src, w, h, c, m, f); if (r) return r; }
  return null;
}

function onText(text) {
  if (!text || seen.has(text)) return;
  seen.add(text); setTimeout(() => seen.delete(text), 4000);
  $('#finder').classList.add('hit'); setTimeout(() => $('#finder').classList.remove('hit'), 600);
  try { navigator.vibrate && navigator.vibrate(30); } catch {}
  try { showResult(OTP.parseAny(text)); }
  catch (e) { $('#cmsg').textContent = e.message; }
}

async function startCam(deviceId) {
  stopCam();
  const base = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { ...base, deviceId: { exact: deviceId } } : base, audio: false });
  } catch (e) {
    $('#cmsg').textContent = e.name === 'NotAllowedError' ? t('camera_denied') : t('no_camera');
    return;
  }
  const track = stream.getVideoTracks()[0];
  try { // continuous autofocus / exposure where the camera supports it
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    const adv = {};
    if (caps.focusMode && caps.focusMode.includes('continuous')) adv.focusMode = 'continuous';
    if (caps.exposureMode && caps.exposureMode.includes('continuous')) adv.exposureMode = 'continuous';
    if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
    const zoom = $('#zoom');
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      zoom.hidden = false; zoom.min = caps.zoom.min; zoom.max = caps.zoom.max; zoom.step = caps.zoom.step || 0.1;
      zoom.value = track.getSettings().zoom || caps.zoom.min;
      zoom.oninput = () => track.applyConstraints({ advanced: [{ zoom: +zoom.value }] }).catch(() => {});
    } else zoom.hidden = true;
  } catch {}
  const v = $('#v'); v.srcObject = stream; await v.play();
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const cur = track.getSettings().deviceId;
  $('#cams').innerHTML = cams.map((c, i) => `<option value="${c.deviceId}" ${c.deviceId === cur ? 'selected' : ''}>${esc(c.label || t('camera_n') + (i + 1))}</option>`).join('');
  $('#cmsg').textContent = t('show_qr_frame');
  let last = 0, best = null, windowStart = 0;
  const loop = async ts => {
    raf = requestAnimationFrame(loop);
    if (paused || busy || ts - last < 60 || v.readyState < 2) return;
    last = ts; busy = true;
    try {
      const w = v.videoWidth, h = v.videoHeight;
      const sc = sharpness(v, w, h);
      isSharpFrame(sc);
      // quick single pass on every frame
      const t1 = await detectFrame(v, w, h, false);
      if (t1) return onText(t1);
      // keep the sharpest frame of the current ~0.7 s window, then analyse it with every pass
      if (!best || sc > best.s) { const bmp = await createImageBitmap(v); if (best) best.f.close(); best = { f: bmp, s: sc }; }
      if (ts - windowStart > 700 && best) {
        const b = best; best = null; windowStart = ts;
        const t2 = await detectFrame(b.f, b.f.width, b.f.height, true);
        b.f.close();
        if (t2) onText(t2);
      }
    } finally { busy = false; }
  };
  raf = requestAnimationFrame(loop);
}
function stopCam() { cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach(tr => tr.stop()); stream = null; }
$('#cams').onchange = e => startCam(e.target.value);
$('#mirror').onclick = () => $('#v').classList.toggle('mirror');

/* burst: grab ~1.2 s of frames, then try every pass on each — catches the one sharp frame between shakes */
async function burst() {
  const v = $('#v'); if (!stream || v.readyState < 2) return;
  paused = true;
  const btn = $('#snap'); btn.disabled = true;
  $('#cmsg').textContent = t('hold_burst');
  const frames = [];
  for (let i = 0; i < 24; i++) {
    const f = await createImageBitmap(v);
    frames.push({ f, s: sharpness(f, f.width, f.height) });
    await new Promise(r => setTimeout(r, 50));
  }
  $('#cmsg').textContent = t('analysing');
  frames.sort((a, b) => b.s - a.s);
  let text = null;
  for (const [i, { f }] of frames.entries()) { if (!text && i < 8) text = await detectFrame(f, f.width, f.height, true); f.close(); }
  btn.disabled = false;
  if (text) { paused = false; onText(text); }
  else { $('#cmsg').textContent = t('burst_failed'); paused = false; }
}
$('#snap').onclick = burst;
document.addEventListener('keydown', e => { if (e.code === 'Space' && !$('#camera').hidden && e.target === document.body) { e.preventDefault(); burst(); } });

/* ---------- files ---------- */
async function handleFiles(files) {
  const found = [], errors = [];
  for (const f of files) {
    if (f.type.startsWith('image/')) {
      const bmp = await createImageBitmap(f);
      const text = decode(bmp, bmp.width, bmp.height);
      if (!text) { errors.push(`${f.name}${t('no_qr_suffix')}`); continue; }
      try { found.push(...OTP.parseAny(text)); } catch (e) { errors.push(`${f.name}: ${e.message}`); }
    } else {
      const text = await f.text();
      try { found.push(...OTP.parseBackup(text)); } catch (e) { errors.push(`${f.name}: ${e.message}`); }
    }
  }
  if (found.length) showResult(found); else showError(errors.join(' · ') || t('nothing_found'));
}
$('#fi').onchange = e => handleFiles([...e.target.files]);
const drop = $('#drop');
drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); handleFiles([...e.dataTransfer.files]); };
document.addEventListener('paste', e => {
  const files = [...e.clipboardData.files];
  if (files.length) { setTab('file'); handleFiles(files); return; }
  const txt = e.clipboardData.getData('text').trim();
  if (txt) { try { showResult(OTP.parseBackup(txt)); } catch (err) { showError(err.message); } }
});
window.addEventListener('beforeunload', stopCam);

setTab(location.hash === '#file' ? 'file' : 'camera');
