import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { defaultSpan } from '@/shared/calendar';
import { ApiError, api, send } from '@/web/lib/api';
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

/**
 * The last answer stays while the next is loading, but not once a request failed: what was shown of
 * an account that is gone by now would come back for a moment.
 */
export function useProjection(search: CalendarSearch) {
  const client = useQueryClient();
  const hasFailed = useRef(false);
  const query = useQuery({
    ...projectionOptions(search),
    placeholderData: (previous) => (hasFailed.current ? undefined : previous),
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
