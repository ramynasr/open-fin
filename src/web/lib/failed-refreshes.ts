import type { Query, QueryCache, QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * The queries whose last refresh failed, so that what they hold is from before. The query itself forgets
 * that: a next page that loads, or an edit that shows at once, makes it a success again.
 */
const failed = new WeakSet<Query>();

/** Whether the last request was for one more page, and not for all that is there. */
const isForMore = ({ state }: Query) => Boolean(state.fetchMeta?.fetchMore);

/** Remembers it of every query of this cache. */
export const noteRefreshes = (cache: QueryCache) =>
  cache.subscribe((event) => {
    if (event.type !== 'updated' || isForMore(event.query)) return;
    const { query, action } = event;
    if (action.type === 'error' && query.state.data !== undefined) failed.add(query);
    // `manual` is what was written into the cache, and not an answer.
    if (action.type === 'success' && !action.manual) failed.delete(query);
  });

/** For figures that are put under another key as well: they are as old there. */
export function copyRefresh(client: QueryClient, from: QueryKey, to: QueryKey) {
  const cache = client.getQueryCache();
  const [source, copy] = [from, to].map((queryKey) => cache.find({ queryKey }));
  if (!source || !copy) return;
  if (failed.has(source)) failed.add(copy);
  else failed.delete(copy);
}

/** Of a result of `useQuery` or `useInfiniteQuery`. */
type Refetch = (options?: { cancelRefetch?: boolean }) => unknown;

/** Whether there is nothing yet, as the first load failed. */
const isMissing = ({ state }: Query) => state.status === 'error' && state.data === undefined;

/**
 * The query behind a result, if it could not be loaded or refreshed. A result does not name its query,
 * but its `refetch` is that of its observer alone.
 */
function failedOf(cache: QueryCache, refetch: Refetch): Query | undefined {
  const query = cache
    .getAll()
    .find(({ observers }) => observers.some((observer) => observer.refetch === refetch));
  return query && (failed.has(query) || isMissing(query)) ? query : undefined;
}

/**
 * Whether a refresh failed for one of these results, and whether that is tried again. `missing` when all
 * that failed is a first load, which the page tells of in the place of what is missing.
 */
export function refreshOf(cache: QueryCache, all: readonly Refetch[]) {
  const broken = all.flatMap((refetch) => failedOf(cache, refetch) ?? []);
  if (broken.length === 0) return 'fine';
  const old = broken.filter((query) => failed.has(query));
  if (old.length === 0) return 'missing';
  const isTrying = old.some((query) => query.state.fetchStatus !== 'idle' && !isForMore(query));
  return isTrying ? 'trying' : 'failed';
}

/** Asks again for those that failed. Two cards can share a query, and it is asked for once. */
export function tryAgain(cache: QueryCache, all: readonly Refetch[]) {
  for (const refetch of all) {
    const query = failedOf(cache, refetch);
    // A next page on its way would else be taken for the refresh. It is asked for again as one scrolls.
    if (query) void refetch({ cancelRefetch: isForMore(query) });
  }
}
