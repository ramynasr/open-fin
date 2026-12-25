import { useSyncExternalStore } from 'react';
import { readStored, writeStored } from './storage';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'openfin.theme';

// The class on <html> is the source of truth; index.html sets it before the first paint.
const root = document.documentElement;
const listeners = new Set<() => void>();

// Until a theme is chosen, follow the system, also when it changes while the app is open.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', ({ matches }) => {
  if (!readStored(STORAGE_KEY)) applyTheme(matches ? 'dark' : 'light');
});

function applyTheme(theme: Theme) {
  root.classList.toggle('dark', theme === 'dark');
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Applies a theme and remembers it as this person's choice. */
export function setTheme(theme: Theme) {
  writeStored(STORAGE_KEY, theme);
  applyTheme(theme);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () =>
    root.classList.contains('dark') ? 'dark' : 'light',
  );
}
