import { useSyncExternalStore } from 'react';
import type { ThemeChoice } from '@/shared/data';
import { readStored, writeStored } from './storage';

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
  const isDark = choice === 'system' ? systemIsDark.matches : choice === 'dark';
  root.classList.toggle('dark', isDark);
  // What the phone or the window shows around the page. index.html has both colours.
  const around = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (around) around.content = (isDark ? around.dataset.dark : around.dataset.light) ?? '';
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
  writeStored(STORAGE_KEY, next);
  applyChoice();
}

/** Ends the wait of index.html for the theme: by now it is known, or will not be soon. */
export const showTheme = () => root.classList.remove('theme-unknown');

/**
 * What the button for the theme goes to: first to the other one than is shown, then to that of this
 * device by its name, and then back to following the device.
 */
function nextChoice(): ThemeChoice {
  const isDark = root.classList.contains('dark');
  if (choice !== 'system' && isDark === systemIsDark.matches) return 'system';
  return isDark ? 'light' : 'dark';
}
export const useNextTheme = () => useSyncExternalStore(subscribe, nextChoice);

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () =>
    root.classList.contains('dark') ? 'dark' : 'light',
  );
}
