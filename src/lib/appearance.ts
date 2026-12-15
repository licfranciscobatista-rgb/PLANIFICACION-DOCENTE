/**
 * Preferencias de apariencia de la página. Se guardan en este navegador (localStorage), igual que
 * el modo claro u oscuro, y se aplican como atributos de <html>: data-theme y data-accent.
 */

export type ThemeChoice = 'light' | 'dark' | 'system';
export type AccentChoice = 'emerald' | 'indigo' | 'sage';

export const THEME_STORAGE_KEY = 'registro-docente-theme';
export const ACCENT_STORAGE_KEY = 'registro-docente-accent';
/** Se emite al cambiar la apariencia para que el botón de modo de la cabecera se actualice. */
export const APPEARANCE_EVENT = 'registro-docente-appearance';

export const ACCENT_CHOICES: { id: AccentChoice; label: string }[] = [
  { id: 'emerald', label: 'Esmeralda' },
  { id: 'indigo', label: 'Índigo' },
  { id: 'sage', label: 'Salvia' },
];

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* La preferencia se aplica igual en esta carga de la página. */
  }
}

export function systemTheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function readThemeChoice(): ThemeChoice {
  const saved = readStorage(THEME_STORAGE_KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

export function readAccentChoice(): AccentChoice {
  const saved = readStorage(ACCENT_STORAGE_KEY);
  return saved === 'indigo' || saved === 'sage' ? saved : 'emerald';
}

function announce() {
  window.dispatchEvent(new Event(APPEARANCE_EVENT));
}

/** Aplica y guarda el modo. «system» sigue al equipo y borra la elección guardada. */
export function applyThemeChoice(choice: ThemeChoice) {
  document.documentElement.dataset.theme = choice === 'system' ? systemTheme() : choice;
  writeStorage(THEME_STORAGE_KEY, choice === 'system' ? null : choice);
  announce();
}

/** Aplica y guarda el color de la app. Esmeralda es el color por defecto. */
export function applyAccentChoice(accent: AccentChoice) {
  if (accent === 'emerald') delete document.documentElement.dataset.accent;
  else document.documentElement.dataset.accent = accent;
  writeStorage(ACCENT_STORAGE_KEY, accent === 'emerald' ? null : accent);
  announce();
}
