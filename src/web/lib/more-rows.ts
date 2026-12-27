import type { UseInfiniteQueryResult } from '@tanstack/react-query';

type Pages = Pick<UseInfiniteQueryResult, 'hasNextPage' | 'isFetching' | 'isFetchNextPageError'>;

/**
 * What a `DataTable` takes as `more`. While the list refreshes, the next page has to wait: asking for it
 * would stop the refresh, and the rows above would stay as they were.
 */
export const moreRows = ({ hasNextPage, isFetching, isFetchNextPageError }: Pages) =>
  !hasNextPage ? undefined : isFetching ? 'loading' : isFetchNextPageError ? 'error' : 'idle';
