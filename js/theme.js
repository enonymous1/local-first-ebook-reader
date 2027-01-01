// Light / Dark / Auto. Auto is the default, the stored value is the mode,
// and Auto follows the OS live.

const KEY = 'lfer-theme-mode';
const MODES = ['light', 'dark', 'auto'];

export function storedMode() {
  try {
    const value = localStorage.getItem(KEY);
    return MODES.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export function effectiveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(mode) {
  const effective = effectiveTheme(mode);
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themeMode = mode;
  return effective;
}

export function setMode(mode) {
  const next = MODES.includes(mode) ? mode : 'auto';
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private browsing may refuse storage; theme still applies this session.
  }
  return applyTheme(next);
}

export function watchSystemTheme(onChange) {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener('change', () => {
    if (storedMode() === 'auto') onChange(applyTheme('auto'));
  });
}
