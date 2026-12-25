import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo } from 'react';
import { type Filter, filterFromParams, filterParamNames, filterToParams } from '@/shared/filters';

/**
 * The filter in the URL of the page, and a function that changes it, for `FilterBar`. Other search
 * params stay. Each change is a step in the history, so that Back undoes it.
 */
export function useUrlFilter(): [Filter, (filter: Filter) => void] {
  const search: Record<string, unknown> = useSearch({ strict: false });
  const navigate = useNavigate();
  const filter = useMemo(() => filterFromParams(search), [search]);

  function setFilter(next: Filter) {
    const change = (previous: Record<string, unknown>) => ({
      ...Object.fromEntries(
        Object.entries(previous).filter(([name]) => !filterParamNames.includes(name)),
      ),
      ...filterToParams(next),
    });
    // Each route knows the type of its own search params only.
    void navigate({ to: '.', search: change as never, resetScroll: false });
  }
  return [filter, setFilter];
}
