import { useMemo } from 'react';
import { searchNames } from '@/shared/search/names';
import { useReference } from '@/web/lib/reference';

const noReference = { accounts: [], categories: [], tags: [], payees: [] };

/** The names to read and write searches with. Without them a search would show ids for a moment. */
export function useSearchNames() {
  const { data, isError } = useReference();
  const names = useMemo(() => searchNames(data ?? noReference), [data]);
  return { names, isReady: data !== undefined || isError };
}
