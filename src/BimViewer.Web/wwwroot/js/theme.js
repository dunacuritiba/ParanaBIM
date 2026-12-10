const STORAGE_KEY = 'paranabim-theme';

export function initTheme(onThemeChange) {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  function resolveEffectiveTheme() {
    const explicit = root.dataset.theme;
    if (explicit === 'dark' || explicit === 'light') {
      return explicit;
    }
    return media.matches ? 'dark' : 'light';
  }

  function applyTheme(mode) {
    if (mode === 'dark' || mode === 'light') {
      root.dataset.theme = mode;
      localStorage.setItem(STORAGE_KEY, mode);
    } else {
      delete root.dataset.theme;
      localStorage.removeItem(STORAGE_KEY);
    }
    onThemeChange?.(resolveEffectiveTheme());
  }

  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'dark' || saved === 'light') {
    root.dataset.theme = saved;
  }

  media.addEventListener('change', () => {
    if (!root.dataset.theme) {
      onThemeChange?.(resolveEffectiveTheme());
    }
  });

  const btn = document.getElementById('btn-theme');
  btn?.addEventListener('click', () => {
    const next = resolveEffectiveTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  onThemeChange?.(resolveEffectiveTheme());
}
