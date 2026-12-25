import { useSyncExternalStore } from 'react';
import type { ThemeChoice } from '@/shared/data';
import { readStored, removeStored, writeStored } from './storage';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'openfin.theme';

// The class on <html> is the source of truth; index.html sets it before the first paint.
const root = document.documentElement;
const listeners = new Set<() => void>();

// Until a theme is chosen, follow the system, also when it changes while the app is open.
const systemIsDark = matchMedia('(prefers-color-scheme: dark)');
let choice = (readStored(STORAGE_KEY) ?? 'system') as ThemeChoice;
systemIsDark.addEventListener('change', () => applyChoice());

function applyChoice() {
  root.classList.toggle('dark', choice === 'system' ? systemIsDark.matches : choice === 'dark');
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Applies a choice, and keeps it in this browser for the first paint of the next visit. The server
 * keeps it for good: change it with `useSavePreferences`.
 */
export function setTheme(next: ThemeChoice) {
  choice = next;
  if (next === 'system') removeStored(STORAGE_KEY);
  else writeStored(STORAGE_KEY, next);
  applyChoice();
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () =>
    root.classList.contains('dark') ? 'dark' : 'light',
  );
}
