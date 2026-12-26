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
  hasQuestion: boolean;
  /** An iPhone or iPad, where no browser lets a page ask. */
  isApple: boolean;
  /** Whether this browser ever sends the question. */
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
  | 'insecure'
  | 'unable';

export function chooseState(facts: Facts): InstallState {
  if (facts.isStandalone) return 'opened';
  if (!facts.isSecure) return 'insecure';
  if (facts.isInstalled) return 'installed';
  if (facts.hasQuestion) return 'ask';
  if (facts.isApple) return 'by-hand';
  return facts.canAsk ? 'not-yet' : 'unable';
}

/** An iPad says that it is a Mac, but no Mac has a touch screen. */
export const isAppleTouch = ({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>) =>
  /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);

let question: InstallQuestion | null = null;
let isInstalled = false;
const listeners = new Set<() => void>();

function learn(next: { question: InstallQuestion | null; isInstalled: boolean }) {
  ({ question, isInstalled } = next);
  for (const listener of listeners) listener();
}

window.addEventListener('beforeinstallprompt', (event) => {
  // Kept for the button. Chrome on Android would otherwise show a bar of its own.
  event.preventDefault();
  learn({ question: event as InstallQuestion, isInstalled: false });
});
window.addEventListener('appinstalled', () => learn({ question: null, isInstalled: true }));

/** Shows the question of the browser. It can be shown once; after a no, the browser may send another. */
export async function askToInstall() {
  const asked = question;
  if (!asked) return;
  await asked.prompt();
  const { outcome } = await asked.userChoice;
  if (outcome === 'accepted') learn({ question: null, isInstalled: true });
  else if (question === asked) learn({ question: null, isInstalled });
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
      isInstalled,
      hasQuestion: question !== null,
      isApple: isAppleTouch(navigator),
      canAsk: 'onbeforeinstallprompt' in window,
    }),
  );
}
