import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useReducer } from 'react';
import { toast } from 'sonner';
import { dataVersionHeader } from '@/shared/data';
import { todayHeader } from '@/shared/dates';
import { currentVisit, isSignedOut, signedOut } from './sign-in';
import { knownDay, learnToday } from './today';

/** Which set of records this page shows. Null until the server has answered once. */
let version: string | null = null;
const listeners = new Set<() => void>();

/**
 * `fetch` for the API. It notes what day it is to the server. It also notices an answer from another
 * set of records, and sends along with each change which one it is meant for, so that the server can
 * refuse one meant for the records of before. And it notices when the server wants a password.
 */
export async function fetchData(input: RequestInfo | URL, init: RequestInit = {}) {
  const shown = version;
  const known = knownDay();
  const visit = currentVisit();
  const headers = new Headers(init.headers);
  if (shown && (init.method ?? 'GET') !== 'GET') headers.set(dataVersionHeader, shown);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) signedOut(visit);
  const day = response.headers.get(todayHeader);
  // One that took over midnight still says the day before.
  if (day && known === knownDay()) learnToday(day);
  const found = response.headers.get(dataVersionHeader);
  // An answer that took long may be from before a change that is known by now.
  if (found && found !== version && shown === version) {
    version = found;
    if (shown) for (const listener of listeners) listener();
  }
  return response;
}

/** How often a page that nobody uses looks whether its records are still there, and still open to it. */
export const pollInterval = 15_000;

/**
 * Counts how often other records took the place of those shown, by a restore here, in another tab or
 * in another browser. By then everything the page had loaded is forgotten: give what is under it
 * the count as its `key`, so that no form or selection stays that is about records of before.
 */
export function useReplacements(client: QueryClient): number {
  const [count, add] = useReducer((before: number) => before + 1, 0);
  useEffect(() => {
    const onReplaced = () => {
      client.clear();
      add();
      toast.success('The records on this page are those that were just restored', {
        id: 'data-replaced',
      });
    };
    const look = () => {
      // Without an answer there is nothing to tell. Whoever uses the page finds out by themselves.
      if (document.hidden || isSignedOut()) return;
      fetchData('/api/access/session').catch(() => {});
    };
    listeners.add(onReplaced);
    const timer = setInterval(look, pollInterval);
    document.addEventListener('visibilitychange', look);
    return () => {
      listeners.delete(onReplaced);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [client]);
  useEffect(() => {
    // What had the focus is gone, and the keyboard would start at the top of the window.
    if (count > 0) document.getElementById('content')?.focus();
  }, [count]);
  return count;
}
