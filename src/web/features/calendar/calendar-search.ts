import { useNavigate } from '@tanstack/react-router';
import { accountIdsText, defaultSpan, type Span, spans } from '@/shared/calendar';
import { isoDate } from '@/shared/dates';
import { currencies } from '@/shared/money';
import { ownSearch } from '@/web/lib/search-params';

export const calendarSearch = ownSearch({
  span: spans,
  /** The accounts it is about. Without it, the server chooses: the cash accounts. */
  account: (text) => accountIdsText.safeParse(text).success,
  overdue: ['out'],
  /** The day whose events are open beside the page, and in which currency. */
  day: (text) => isoDate.safeParse(text).success,
  currency: currencies,
});
export type CalendarSearch = ReturnType<typeof calendarSearch>;

export const spanLabels: Record<Span, string> = {
  '2w': 'Next 2 weeks',
  '1m': 'Next month',
  '2m': 'Next 2 months',
  '3m': 'Next 3 months',
  '6m': 'Next 6 months',
  '12m': 'Next 12 months',
};

/** What a page opens with stays out of its URL. */
export const spanParam = (span: Span) => (span === defaultSpan ? undefined : span);

/** Changes some search params of the page and keeps the rest, and the place on the page. */
export function useCalendarSearch() {
  const navigate = useNavigate({ from: '/calendar' });
  return (changes: Partial<CalendarSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...changes }), resetScroll: false });
}
