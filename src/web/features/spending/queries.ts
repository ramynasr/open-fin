import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type Filter, filterToParams } from '@/shared/filters';
import type { SpendingRequest } from '@/shared/spending';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { useToday } from '@/web/lib/today';

/**
 * Everything the page shows of a period except the lines, which come from the reports. `on` is the day
 * from `useToday`.
 */
export const spendingQueryOptions = (on: string, own: SpendingRequest, filter: Filter) => {
  const query = { ...own, ...filterToParams(filter) };
  return featureQuery({
    // A period in progress moves with the day, so a page left open overnight asks again.
    queryKey: ['spending', query, on],
    dependsOn: ['transactions', 'accounts', 'categories', 'tags', 'payees', 'attachments'],
    queryFn: () => send(api.spending.$get({ query })),
  });
};

/** The last answer stays while the next is loading. */
export const useSpending = (own: SpendingRequest, filter: Filter) =>
  useQuery({ ...spendingQueryOptions(useToday(), own, filter), placeholderData: keepPreviousData });
