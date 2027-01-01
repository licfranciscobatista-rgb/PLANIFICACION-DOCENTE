'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { APPEARANCE_EVENT, applyThemeChoice, readThemeChoice, systemTheme } from '@/lib/appearance';

type Theme = 'light' | 'dark';

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('light');
  useEffect(() => {
    const sync = () =>
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    sync();
    // Con «Según el equipo» la página sigue los cambios de modo del sistema.
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (readThemeChoice() !== 'system') return;
      document.documentElement.dataset.theme = systemTheme();
      sync();
    };
    // En papel siempre va el modo claro: el oscuro deja los textos en un gris casi blanco.
    const root = document.documentElement;
    let onScreen = root.dataset.theme;
    const beforePrint = () => {
      onScreen = root.dataset.theme;
      root.dataset.theme = 'light';
    };
    const afterPrint = () => {
      root.dataset.theme = onScreen;
    };
    window.addEventListener(APPEARANCE_EVENT, sync);
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    media.addEventListener('change', onSystemChange);
    return () => {
      window.removeEventListener(APPEARANCE_EVENT, sync);
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
      media.removeEventListener('change', onSystemChange);
    };
  }, []);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const label = next === 'dark' ? 'Activar modo oscuro' : 'Activar modo claro';

  return (
    <button
      type="button"
      className="button secondary theme-toggle no-print"
      aria-label={label}
      aria-pressed={theme === 'dark'}
      title={label}
      onClick={() => applyThemeChoice(next)}
    >
      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
      <span>{theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}</span>
    </button>
  );
}
