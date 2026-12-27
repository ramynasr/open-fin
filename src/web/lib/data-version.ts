import type { Query, QueryClient } from '@tanstack/react-query';
import { useEffect, useReducer } from 'react';
import { toast } from 'sonner';
import { changesHeader, dataReplaced, dataVersionHeader } from '@/shared/data';
import { todayHeader } from '@/shared/dates';
import { currentVisit, isSignedOut, signedOut } from './sign-in';
import { knownDay, learnToday } from './today';

/** Which set of records this page shows. Null until the server has answered once. */
let version: string | null = null;
const listeners = new Set<() => void>();

/** Which records an operation is about, for the options of its requests. */
export interface Records {
  headers: Record<string, string>;
}

/**
 * The records that are shown now. An operation of several requests takes this as it begins and gives it
 * with each of them, those that only look something up included. Else the ones after a restore would be
 * meant for the restored records.
 */
export const recordsNow = (): Records => ({
  headers: version ? { [dataVersionHeader]: version } : {},
});

/** The answer to what was meant for records that others took the place of. */
function refuseReplaced(): Response {
  const { status, code, message } = dataReplaced;
  return Response.json({ error: { code, message } }, { status });
}

/** Up to which change of the records the page is, as the server calls it. Null until it has answered once. */
let state: string | null = null;
/** Something changed that the page may not show yet, so the next look asks for everything again. */
let isBehind = false;
const changeListeners = new Set<() => void>();

/** For what changes without a change to the records, such as how long ago something was. */
const longest = 5 * 60_000;

/**
 * Whether to ask for what is on the page again on a return to it: not when the server would have told
 * of a change since. What changed is marked as out of date by `useReplacements`.
 */
export const mayBeOld = (query: Pick<Query, 'isStaleByTime'>): boolean =>
  state === null || query.isStaleByTime(longest);

/** Takes in what an answer says about changes. One made here says from which state to which it went. */
function noteChanges(said: string | null) {
  if (!said) return;
  const [before = '', after = before] = said.split(' ');
  state ??= before;
  if (before !== state) isBehind = true;
  else if (after !== before) state = after;
  else return;
  for (const listener of changeListeners) listener();
}

/**
 * `fetch` for the API. It notes what day it is to the server, and whether the records changed. It also
 * notices an answer from another set of records, and sends along with each change which one it is meant
 * for, so that the server can refuse one meant for the records of before. An answer that comes from
 * those after others took their place counts as such a refusal: what it says is not so any more. So does
 * no answer at all by then, or it would be offered to be sent again. And it notices when the server wants
 * a password.
 */
export async function fetchData(input: RequestInfo | URL, init: RequestInit = {}) {
  const shown = version;
  const known = knownDay();
  const visit = currentVisit();
  const headers = new Headers(init.headers);
  const named = headers.get(dataVersionHeader);
  if (shown && !named && (init.method ?? 'GET') !== 'GET') headers.set(dataVersionHeader, shown);
  const meant = named ?? shown;
  const response = await fetch(input, { ...init, headers }).catch((error: unknown) => {
    if (meant && meant !== version && !init.signal?.aborted) return refuseReplaced();
    throw error;
  });
  if (response.status === 401) signedOut(visit);
  const day = response.headers.get(todayHeader);
  // One that took over midnight still says the day before.
  if (day && known === knownDay()) {
    // Many figures are those of a day.
    if (known && day !== known) isBehind = true;
    learnToday(day);
  }
  noteChanges(response.headers.get(changesHeader));
  const found = response.headers.get(dataVersionHeader);
  // An answer that took long may be from before a change that is known by now.
  if (found && found !== version && shown === version) {
    version = found;
    if (shown) for (const listener of listeners) listener();
  }
  if (meant && meant !== version && (named || found === meant)) return refuseReplaced();
  return response;
}

/**
 * Takes away the messages with a button, which would do something to other records than they are about.
 * The button goes first: it could still be pressed while the message fades out.
 */
function removeOffers() {
  for (const message of toast.getToasts()) {
    if (!('action' in message) || !message.action) continue;
    toast(message.title, { ...message, action: undefined });
    toast.dismiss(message.id);
  }
}

/** How often a page looks whether its records are still there, still the same, and still open to it. */
export const pollInterval = 15_000;

/**
 * Looks at the server every so often, and on each return to the page. What changed elsewhere since the
 * last look is asked for again.
 *
 * Counts how often other records took the place of those shown, by a restore here, in another tab or
 * in another browser. By then everything the page had loaded is forgotten: give what is under it
 * the count as its `key`, so that no form or selection stays that is about records of before.
 */
export function useReplacements(client: QueryClient): number {
  const [count, add] = useReducer((before: number) => before + 1, 0);
  useEffect(() => {
    const onReplaced = () => {
      client.clear();
      removeOffers();
      add();
      toast.success('The records on this page are those that were just restored', {
        id: 'data-replaced',
      });
    };
    // A change made here has its own way to say what to ask for again. The rest is only marked, for the
    // next return to the page.
    const onChange = () => {
      // An answer on its way may be from before, and takes the mark away as it arrives.
      if (client.isFetching() > 0) isBehind = true;
      void client.invalidateQueries({ refetchType: 'none' });
    };
    const look = async () => {
      if (document.hidden || isSignedOut()) return;
      const shown = state;
      // Without an answer there is nothing to tell. Whoever uses the page finds out by themselves.
      const response = await fetchData('/api/access/session').catch(() => null);
      const found = response?.headers.get(changesHeader);
      // An answer that took long may be from before a change that is known by now.
      if (!found || !isBehind || state !== shown) return;
      // The page shows a change before it is saved, and an answer from now would take that back.
      if (client.isMutating() > 0) return;
      state = found;
      // A first answer on its way may be from before, and cannot be asked for anew until it is here.
      isBehind = client.isFetching({ predicate: (query) => query.state.data === undefined }) > 0;
      void client.invalidateQueries({
        predicate: ({ observers }) =>
          observers.every(({ options }) => options.refetchOnWindowFocus !== false),
      });
    };
    listeners.add(onReplaced);
    changeListeners.add(onChange);
    const timer = setInterval(look, pollInterval);
    document.addEventListener('visibilitychange', look);
    return () => {
      listeners.delete(onReplaced);
      changeListeners.delete(onChange);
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
