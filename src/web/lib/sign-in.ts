import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

/** Counts the times someone signed in here. */
let visit = 0;
let isLocked = false;
/** Someone signed in, and the app is not there yet. */
let isEntering = false;
const listeners = new Set<() => void>();

function change(locked: boolean) {
  isLocked = locked;
  for (const listener of listeners) listener();
}

export const currentVisit = () => visit;
export const isSignedOut = () => isLocked;

/** The server wants a password. An answer to a request from before the last sign-in says nothing. */
export function signedOut(during = visit) {
  if (during === visit && !isLocked) change(true);
}

export function signedIn() {
  visit += 1;
  if (!isLocked) return;
  isEntering = true;
  change(false);
}

/**
 * For the app as it takes the place of the login page. The field that had the focus is gone, and the
 * keyboard would start at the top of the window.
 */
export function useFocusAfterSignIn() {
  useEffect(() => {
    if (isEntering) document.getElementById('content')?.focus();
    isEntering = false;
  }, []);
}

/**
 * Whether to ask for the password in place of the app. By then everything the page had loaded is
 * forgotten, so that nothing of it is left for whoever sits there.
 */
export function useSignedOut(client: QueryClient): boolean {
  const [locked, setLocked] = useState(isLocked);
  useEffect(() => {
    const update = () => {
      if (isLocked) client.clear();
      // Messages name records, and stay for a while. Those from while nobody was signed in would be
      // shown as soon as someone is.
      toast.dismiss();
      setLocked(isLocked);
    };
    listeners.add(update);
    if (isLocked !== locked) update();
    return () => {
      listeners.delete(update);
    };
  }, [client, locked]);
  return locked;
}
