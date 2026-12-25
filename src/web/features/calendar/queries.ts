import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { defaultSpan } from '@/shared/calendar';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import type { CalendarSearch } from './calendar-search';

export const projectionOptions = ({
  span = defaultSpan,
  account,
  overdue,
}: Pick<CalendarSearch, 'span' | 'account' | 'overdue'>) => {
  const query = { span, account, overdue };
  return featureQuery({
    queryKey: ['calendar', 'projection', query],
    dependsOn: ['transactions', 'accounts', 'recurring', 'payees'],
    queryFn: () => send(api.calendar.projection.$get({ query })),
  });
};

const monthOptions = ({ month, account }: Pick<CalendarSearch, 'month' | 'account'>) => {
  const query = { month, account };
  return featureQuery({
    queryKey: ['calendar', 'month', query],
    dependsOn: ['transactions', 'accounts', 'recurring', 'payees'],
    queryFn: () => send(api.calendar.month.$get({ query })),
  });
};

export const useCalendarMonth = (search: CalendarSearch) =>
  useQuery({ ...monthOptions(search), placeholderData: keepPreviousData });

/** The last answer stays while the next is loading. */
export const useProjection = (search: CalendarSearch) =>
  useQuery({ ...projectionOptions(search), placeholderData: keepPreviousData });
