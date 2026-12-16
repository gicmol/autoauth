/* Applies Material You tonal palette from a seed colour + light/dark from system settings. */
(function () {
  const FALLBACK = '#0B57D0';

  function systemAccent() {
    try {
      if (!CSS.supports('color', 'AccentColor')) return null;
      const el = document.createElement('div');
      el.style.color = 'AccentColor';
      el.style.display = 'none';
      document.documentElement.appendChild(el);
      const c = getComputedStyle(el).color;
      el.remove();
      if (!c || c === 'rgb(0, 0, 0)' || c === 'rgba(0, 0, 0, 0)') return null;
      return c;
    } catch { return null; }
  }

  const mq = matchMedia('(prefers-color-scheme: dark)');
  let current = { seed: 'system', theme: 'system' };

  function apply(s) {
    current = { ...current, ...(s || {}) };
    const root = document.documentElement;
    const seed = current.seed === 'system' ? (systemAccent() || FALLBACK) : current.seed;
    root.style.setProperty('--seed', seed);
    const dark = current.theme === 'dark' || (current.theme === 'system' && mq.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    root.style.colorScheme = dark ? 'dark' : 'light';
  }
  mq.addEventListener('change', () => apply());

  window.Theme = { apply, systemAccentAvailable: () => !!systemAccent(), FALLBACK };
  chrome.storage.local.get('settings').then(({ settings }) => apply(settings));
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) apply(ch.settings.newValue); });
})();
