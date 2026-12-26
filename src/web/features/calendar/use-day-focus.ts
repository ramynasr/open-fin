import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { CalendarMonth } from '@/shared/calendar';
import { addPeriods, isUsualYear, periodRange } from '@/shared/dates';
import { useWeekStart } from '@/web/components/ui/calendar';
import { calendarSearch, monthToShow } from './calendar-search';
import { findRest } from './day-sheet';

const monthSteps: Record<string, number> = { PageUp: -1, PageDown: 1 };
type Key = Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>;

/** How many months a key moves: 0 for one that does something else. */
export const monthStep = ({ key, altKey, ctrlKey, metaKey }: Key) =>
  altKey || ctrlKey || metaKey ? 0 : (monthSteps[key] ?? 0);

/** The day of a month with the same number as this date, or the last when the month is shorter. */
function sameDayIn(month: string, date: string) {
  const { to } = periodRange(month);
  const same = `${month}-${date.slice(8)}`;
  return same < to ? same : to;
}

interface MonthAnswer {
  data: CalendarMonth | undefined;
  error: Error | null;
  isPlaceholderData: boolean;
  isMissing: boolean;
}

/**
 * Keeps the focus among the days while the month changes. Neither a grid that waits for the next month
 * nor one that failed can hold it, so the browser drops it. It goes to the day once its month is there,
 * and to the way to try again when that fails. Whoever went elsewhere meanwhile stays there.
 *
 * Put `area` and `onFocus` on the element around what `Answer` shows.
 */
export function useDayFocus(
  { data, error, isPlaceholderData, isMissing }: MonthAnswer,
  thisMonth: string | undefined,
  goTo: (month: string) => void,
) {
  const router = useRouter();
  const weekStart = useWeekStart();
  const area = useRef<HTMLDivElement>(null);
  /** The day that the focus is on its way to, or null for the one the grid begins with. */
  const awaited = useRef<{ date: string | null } | null>(null);
  const hasFailed = isMissing || (!data && error !== null);
  const isLoading = !hasFailed && (!data || isPlaceholderData);
  const shown = hasFailed || isLoading ? undefined : data?.month;

  const isFree = () =>
    document.activeElement === document.body || !!area.current?.contains(document.activeElement);
  /** By the URL, which is ahead of the page when two keys come at once. */
  const asked = () =>
    monthToShow(
      calendarSearch(router.latestLocation.search as Record<string, unknown>),
      weekStart,
    ) ?? thisMonth;

  /** Turns this many months from the one asked for, and gives the day there. */
  function turn(step: number, from: string, isRepeat: boolean): string | null {
    // A key that is held down would go through the years, with a request for each month.
    if (isRepeat && awaited.current) return null;
    const next = addPeriods(asked() ?? from.slice(0, 7), step);
    if (!isUsualYear(next)) return null;
    const date = sameDayIn(next, from);
    awaited.current = { date };
    goTo(next);
    return date;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when something else is shown
  useEffect(() => {
    if (!awaited.current || isLoading) return;
    if (!isFree()) {
      awaited.current = null;
      return;
    }
    if (hasFailed) {
      area.current?.querySelector('button')?.focus();
      return;
    }
    const { date } = awaited.current;
    // The month of the day can still be to come, when two keys came at once.
    if (date && shown && !date.startsWith(shown) && asked() !== shown) return;
    awaited.current = null;
    if (date && shown && !date.startsWith(shown)) return;
    const day = date ? `[data-date="${date}"]` : '[data-date][tabindex="0"]';
    (area.current?.querySelector<HTMLElement>(day) ?? findRest(area.current))?.focus();
  }, [isLoading, hasFailed, shown]);

  // Without the focus, the grid does not get the keys, and the browser would scroll the page.
  useEffect(() => {
    if (!isLoading) return;
    function handleKeyDown(event: KeyboardEvent) {
      const step = monthStep(event);
      const from = awaited.current?.date;
      if (!step || !from || event.defaultPrevented || !isFree()) return;
      event.preventDefault();
      turn(step, from, event.repeat);
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  });

  return {
    turn,
    area: {
      ref: area,
      // What it is on goes away once the month is here.
      onFocus: () => {
        if (hasFailed) awaited.current ??= { date: null };
      },
    },
  };
}
