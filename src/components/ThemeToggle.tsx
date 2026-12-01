'use client';
import { useEffect, useState } from 'react';

type Theme = 'system' | 'light' | 'dark';
const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const ICON: Record<Theme, string> = { system: '◐', light: '☀', dark: '☾' };

/**
 * Cycles system → light → dark. The choice lives in localStorage and is
 * applied to <html data-theme> before paint by THEME_SCRIPT in the root layout.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => {
    const saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') {
      setTheme(saved);
      // Re-applied here too: hydrating <html> can drop the attribute the
      // early script set.
      document.documentElement.setAttribute('data-theme', saved);
    }
  }, []);

  const cycle = () => {
    const next = NEXT[theme];
    setTheme(next);
    if (next === 'system') {
      localStorage.removeItem('theme');
      document.documentElement.removeAttribute('data-theme');
    } else {
      localStorage.setItem('theme', next);
      document.documentElement.setAttribute('data-theme', next);
    }
  };

  return (
    <button type="button" className="ghost sm" onClick={cycle} title={`Theme: ${theme} (click to change)`}
      aria-label={`Theme: ${theme}`}>
      {ICON[theme]}
    </button>
  );
}

/** Runs before first paint so a dark-mode user never sees a white flash. */
export const THEME_SCRIPT =
  "try{var t=localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}";
