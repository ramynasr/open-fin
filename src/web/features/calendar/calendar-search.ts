import { useNavigate } from '@tanstack/react-router';
import { accountIdsText, defaultSpan, monthGrid, type Span, spans } from '@/shared/calendar';
import type { WeekStart } from '@/shared/data';
import { isoDate, isUsualYear, monthKey, periodOf } from '@/shared/dates';
import { currencies } from '@/shared/money';
import { ownSearch } from '@/web/lib/search-params';

export const calendarSearch = ownSearch({
  /** The projected balances, unless it is the month. */
  view: ['month'],
  /** The month to show, when that is not the current one. */
  month: (text) => monthKey.safeParse(text).success && isUsualYear(text),
  span: spans,
  /** The accounts it is about. Without it, the server chooses: see `ProjectionQuery` and the month's. */
  account: (text) => accountIdsText.safeParse(text).success,
  overdue: ['out'],
  /** The day that is open beside the page, and for the projection in which currency. */
  day: (text) => isoDate.safeParse(text).success && isUsualYear(text),
  currency: currencies,
});
export type CalendarSearch = ReturnType<typeof calendarSearch>;
export type OnChange = (changes: Partial<CalendarSearch>) => void;

export const spanLabels: Record<Span, string> = {
  '2w': 'Next 2 weeks',
  '1m': 'Next month',
  '2m': 'Next 2 months',
  '3m': 'Next 3 months',
  '6m': 'Next 6 months',
  '12m': 'Next 12 months',
};

/** The month to show: that of the day when the weeks of the other one do not have it. */
export function monthToShow(
  { month, day }: CalendarSearch,
  weekStart: WeekStart,
): string | undefined {
  if (!day) return month;
  const weeks = month && monthGrid(month, weekStart);
  return weeks && day >= weeks.from && day <= weeks.to ? month : periodOf(day, 'month');
}

/** What a page opens with stays out of its URL. */
export const spanParam = (span: Span) => (span === defaultSpan ? undefined : span);

/** No day is open. What was open belongs to the choice from before, so each other choice closes it. */
export const noDay = { day: undefined, currency: undefined };

/** Changes some search params of the page and keeps the rest, and the place on the page. */
export function useCalendarSearch() {
  const navigate = useNavigate({ from: '/calendar' });
  return (changes: Partial<CalendarSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...changes }), resetScroll: false });
}
