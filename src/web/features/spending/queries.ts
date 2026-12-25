import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { today } from '@/shared/dates';
import { type Filter, filterToParams } from '@/shared/filters';
import type { SpendingRequest } from '@/shared/spending';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

/** Everything the page shows of a period except the lines, which come from the reports. */
export const spendingQueryOptions = (own: SpendingRequest, filter: Filter) => {
  const query = { ...own, ...filterToParams(filter) };
  return featureQuery({
    // A period in progress moves with the day, so a page left open overnight asks again.
    queryKey: ['spending', query, today()],
    dependsOn: ['transactions', 'accounts', 'categories', 'tags', 'payees', 'attachments'],
    queryFn: () => send(api.spending.$get({ query })),
  });
};

/** The last answer stays while the next is loading. */
export const useSpending = (own: SpendingRequest, filter: Filter) =>
  useQuery({ ...spendingQueryOptions(own, filter), placeholderData: keepPreviousData });
