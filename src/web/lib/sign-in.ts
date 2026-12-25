import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

/** Counts the times someone signed in here. */
let visit = 0;
let isLocked = false;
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
  if (isLocked) change(false);
}

/**
 * Whether to ask for the password in place of the app. By then everything the page had loaded is
 * forgotten, so that nothing of it is left for whoever sits there.
 */
export function useSignedOut(client: QueryClient): boolean {
  const [locked, setLocked] = useState(isLocked);
  useEffect(() => {
    const update = () => {
      if (isLocked) {
        client.clear();
        // Messages name records, and stay for a while.
        toast.dismiss();
      }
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
