import { useSyncExternalStore } from 'react';
import { useMediaQuery } from '@/web/lib/use-media-query';

/** What Chrome and Edge send when a page may ask to be installed. No standard has it yet. */
interface InstallQuestion extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface Facts {
  isStandalone: boolean;
  isSecure: boolean;
  isInstalled: boolean;
  /** The question was shown, and nothing was installed. */
  isRefused: boolean;
  hasQuestion: boolean;
  /** An iPhone or iPad, where no browser lets a page ask. */
  isApple: boolean;
  /** Whether this browser ever sends the question. Others may still install it from their menu. */
  canAsk: boolean;
}

export type InstallState =
  /** This is the installed app. */
  | 'opened'
  /** Installed just now, from this page. */
  | 'installed'
  /** The browser lets the page ask. */
  | 'ask'
  /** By hand, on an iPhone or iPad. */
  | 'by-hand'
  /** The browser may still let the page ask. */
  | 'not-yet'
  /** It did, and may again. */
  | 'not-now'
  | 'insecure'
  | 'unable';

export function chooseState(facts: Facts): InstallState {
  if (facts.isStandalone) return 'opened';
  if (!facts.isSecure) return 'insecure';
  if (facts.isInstalled) return 'installed';
  if (facts.hasQuestion) return 'ask';
  if (facts.isApple) return 'by-hand';
  if (facts.isRefused) return 'not-now';
  return facts.canAsk ? 'not-yet' : 'unable';
}

/** An iPad says that it is a Mac, but no Mac has a touch screen. */
export const isAppleTouch = ({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>) =>
  /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);

let question: InstallQuestion | null = null;
let result: 'installed' | 'refused' | null = null;
const listeners = new Set<() => void>();

function learn(nextQuestion: typeof question, nextResult: typeof result) {
  question = nextQuestion;
  result = nextResult;
  for (const listener of listeners) listener();
}

window.addEventListener('beforeinstallprompt', (event) => {
  // Kept for the button. Chrome on Android would otherwise show a bar of its own.
  event.preventDefault();
  learn(event as InstallQuestion, null);
});
window.addEventListener('appinstalled', () => learn(null, 'installed'));

/** Shows the question of the browser. It can be shown once; after a no, the browser may send another. */
export async function askToInstall() {
  const asked = question;
  if (!asked) return;
  let isAccepted = false;
  try {
    await asked.prompt();
    isAccepted = (await asked.userChoice).outcome === 'accepted';
  } catch {
    // The browser would not show it, and will not show this one later either.
  }
  if (isAccepted) learn(null, 'installed');
  else if (question === asked) learn(null, 'refused');
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInstallState(): InstallState {
  const isStandalone = useMediaQuery('(display-mode: standalone)');
  return useSyncExternalStore(subscribe, () =>
    chooseState({
      isStandalone: isStandalone || ('standalone' in navigator && navigator.standalone === true),
      isSecure: window.isSecureContext,
      isInstalled: result === 'installed',
      isRefused: result === 'refused',
      hasQuestion: question !== null,
      isApple: isAppleTouch(navigator),
      canAsk: 'onbeforeinstallprompt' in window,
    }),
  );
}
