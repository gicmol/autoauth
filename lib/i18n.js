/* i18n: Chrome's _locales (source: uk, translated via Crowdin). */
(function (root) {
  root.t = (key, ...subs) => {
    try { return chrome.i18n.getMessage(key, subs.map(String)) || key; } catch { return key; }
  };
  root.applyI18n = (scope = document) => {
    scope.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = root.t(el.dataset.i18n); });
    scope.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = root.t(el.dataset.i18nTitle); });
    scope.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = root.t(el.dataset.i18nPlaceholder); });
    if (typeof document !== 'undefined') {
      try { document.documentElement.lang = chrome.i18n.getUILanguage(); const ui = (chrome.i18n.getUILanguage() || '').toLowerCase(); document.documentElement.dir = (/^(ar|he|fa|ur)\b/.test(ui) || chrome.i18n.getMessage('@@bidi_dir') === 'rtl') ? 'rtl' : 'ltr'; } catch {}
      const tt = document.querySelector('title[data-i18n]'); if (tt) document.title = root.t(tt.dataset.i18n);
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
