import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

// The class on <html> is the source of truth; index.html sets it before the first paint.
const root = document.documentElement;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function currentTheme(): Theme {
  return root.classList.contains('dark') ? 'dark' : 'light';
}

export function setTheme(theme: Theme) {
  root.classList.toggle('dark', theme === 'dark');
  localStorage.setItem('openfin.theme', theme);
  for (const listener of listeners) listener();
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme);
}
