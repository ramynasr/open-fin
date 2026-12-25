import { queryOptions, useQuery } from '@tanstack/react-query';
import type { Reference } from '@/shared/reference';
import { api, send } from './api';

/**
 * Accounts, categories, tags and payees, once for the whole app. Closed and hidden ones come along,
 * so that a record that still uses one can name it; the pickers leave them out.
 */
export const referenceQueryOptions = queryOptions({
  queryKey: ['reference'],
  queryFn: (): Promise<Reference> => send(api.reference.$get({ query: { include: 'hidden' } })),
  // Changes made here invalidate it. The minute is for what an import or sync adds by itself.
  staleTime: 60_000,
});

export const useReference = () => useQuery(referenceQueryOptions);
