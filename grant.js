/* Asks Chrome for access to one site (needed for automatic code insertion there). */
applyI18n();
const host = (new URLSearchParams(location.search).get('host') || '').replace(/^www\./, '');
const origins = [`https://${host}/*`, `http://${host}/*`, `https://www.${host}/*`, `http://www.${host}/*`];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
document.getElementById('title').innerHTML = esc(t('grant_title', host)).replace(esc(host), `<b>${esc(host)}</b>`);
const done = (text, ok) => {
  document.getElementById('row').remove();
  const p = document.getElementById('text'); p.textContent = text; p.className = ok ? 'ok' : '';
  setTimeout(() => window.close(), 1600);
};
document.getElementById('no').onclick = () => done(t('grant_denied'), false);
document.getElementById('yes').onclick = () => {
  // must be called synchronously inside the click handler (user gesture)
  chrome.permissions.request({ origins }).then(ok => done(ok ? t('grant_ok', host) : t('grant_denied'), ok));
};
