import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo } from 'react';
import { type Filter, filterFromParams, filterParamNames, filterToParams } from '@/shared/filters';

/** A new filter, or how to make it from the one there is, like the setter of `useState` takes. */
export type FilterChange = Filter | ((previous: Filter) => Filter);

/** New texts for a page's own search params. `undefined` takes one out of the URL. */
export type OwnParams = Record<string, string | undefined>;

/**
 * The filter in the URL of the page, and a function that changes it, for `FilterBar`. Other search
 * params stay, unless they are changed along with it. Each change is one step in the history, so
 * that Back undoes it.
 */
export function useUrlFilter(): [Filter, (change: FilterChange, own?: OwnParams) => void] {
  const search: Record<string, unknown> = useSearch({ strict: false });
  const navigate = useNavigate();
  const filter = useMemo(() => filterFromParams(search), [search]);

  function setFilter(change: FilterChange, own: OwnParams = {}) {
    // The router knows of changes that the page does not show yet.
    const next = (previous: Record<string, unknown>) => ({
      ...Object.fromEntries(
        Object.entries(previous).filter(([name]) => !filterParamNames.includes(name)),
      ),
      ...own,
      ...filterToParams(typeof change === 'function' ? change(filterFromParams(previous)) : change),
    });
    // Each route knows the type of its own search params only.
    void navigate({ to: '.', search: next as never, resetScroll: false });
  }
  return [filter, setFilter];
}
