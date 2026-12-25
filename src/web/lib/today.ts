import { useSyncExternalStore } from 'react';
import { today as browserToday } from '@/shared/dates';

/** The day it is to the server. Null until it has answered once. */
let day: string | null = null;
const listeners = new Set<() => void>();

export const knownDay = () => day;

/** For `fetchData`, which gives the day of each answer. Null forgets it. */
export function learnToday(found: string | null) {
  if (found === day) return;
  day = found;
  for (const listener of listeners) listener();
}

/**
 * Today by the server's clock, which also decides every figure: the browser can be in another time
 * zone, or its clock wrong. That one stands in until the first answer. For code outside a component,
 * where `useToday` does not work.
 */
export const today = (): string => day ?? browserToday();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** `today`, for a component: it draws again when another day begins. */
export const useToday = (): string => useSyncExternalStore(subscribe, today);
