import {
  type QueryKey,
  type UseQueryOptions,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { type CalendarMonth, defaultSpan } from '@/shared/calendar';
import { ApiError, api, send } from '@/web/lib/api';
import { copyRefresh } from '@/web/lib/failed-refreshes';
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
    dependsOn: ['transactions', 'accounts', 'recurring', 'refunds', 'payees'],
    queryFn: () => send(api.calendar.projection.$get({ query })),
  });
};

const monthOptions = ({ month, account }: Pick<CalendarSearch, 'month' | 'account'>) => {
  const query = { month, account };
  return featureQuery({
    queryKey: ['calendar', 'month', query],
    dependsOn: ['transactions', 'accounts', 'recurring', 'refunds', 'payees'],
    queryFn: () => send(api.calendar.month.$get({ query })),
  });
};

/**
 * The last answer stays while the next is loading, but not once a request failed: what was shown of
 * an account that is gone by now would come back for a moment.
 */
function useAnswer<T extends object, K extends QueryKey>(options: UseQueryOptions<T, Error, T, K>) {
  const client = useQueryClient();
  const hasFailed = useRef(false);
  const query = useQuery({
    ...options,
    placeholderData: (previous) => (hasFailed.current ? undefined : previous) as never,
  });
  if (query.isError) hasFailed.current = true;
  else if (query.isSuccess && !query.isPlaceholderData) hasFailed.current = false;
  const isMissing = query.error instanceof ApiError && query.error.status === 404;
  useEffect(() => {
    // The other answers at hand can have the missing account in them too.
    if (isMissing) client.removeQueries({ queryKey: ['calendar'], type: 'inactive' });
  }, [client, isMissing]);
  return { ...query, isMissing };
}

export const useProjection = (search: CalendarSearch) => useAnswer(projectionOptions(search));
export const useCalendarMonth = (search: CalendarSearch) => useAnswer(monthOptions(search));

/** Keeps the answer for "this month" under its name too, so that naming the month loads nothing. */
export function useNamedMonth(search: CalendarSearch) {
  const client = useQueryClient();
  return (data: CalendarMonth) => {
    const { queryKey } = monthOptions({ month: data.month, account: search.account });
    client.setQueryData(queryKey, data);
    copyRefresh(client, monthOptions(search).queryKey, queryKey);
  };
}
