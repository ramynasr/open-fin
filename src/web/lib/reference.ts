import { useQuery } from '@tanstack/react-query';
import { api, send } from './api';
import { featureQuery } from './invalidation';

/**
 * Accounts, categories, tags and payees, once for the whole app. Closed and hidden ones come along,
 * so that a record that still uses one can name it; the pickers leave them out.
 */
export const referenceQueryOptions = featureQuery({
  queryKey: ['reference'],
  // Payees come with how often transactions use them.
  dependsOn: ['accounts', 'categories', 'tags', 'payees', 'transactions'],
  queryFn: () => send(api.reference.$get({ query: { include: 'hidden' } })),
  // Changes made here invalidate it. The minute is for what an import or sync adds by itself.
  staleTime: 60_000,
});

export const useReference = () => useQuery(referenceQueryOptions);
