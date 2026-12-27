import type {
  RegisterFilter,
  TransactionPage,
  TransactionRow,
  TransactionTotals,
} from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { dependsOn, paramsOf, type RegisterSort } from './queries';

/** Where the sheet for paper of a list is. What the register opens with stays out of its URL. */
export const printUrl = (filter: RegisterFilter, { id, desc }: RegisterSort) =>
  `/transactions/print?${new URLSearchParams({
    ...paramsOf(filter),
    ...(id !== 'date' && { sort: id }),
    ...(!desc && { order: 'asc' }),
  })}`;

/** The most that the server gives at once. */
const pageSize = '500';

/** Whether these are all the rows that the totals are of, as they were then. */
function isWhole(rows: TransactionRow[], { count, currencies }: TransactionTotals): boolean {
  const sums = new Map<string, number>();
  for (const { currency, matchedAmount } of rows) {
    sums.set(currency, (sums.get(currency) ?? 0) + matchedAmount);
  }
  return rows.length === count && currencies.every((row) => sums.get(row.currency) === row.net);
}

/**
 * Every row that a filter finds, in order, with what they add up to: all of it or an error. `day` is the
 * day that its dates go by. `onRows` is told how many rows there are so far.
 */
export const wholeListQuery = (
  filter: RegisterFilter,
  { id: sort, desc }: RegisterSort,
  day: string,
  onRows: (count: number) => void,
) => {
  const params = paramsOf(filter);
  const query = { ...params, sort, order: desc ? 'desc' : 'asc' } as const;
  return featureQuery({
    queryKey: ['transactions', 'print', query, day],
    dependsOn,
    queryFn: async ({ signal }) => {
      const init = { signal };
      const found = new Map<string, TransactionRow>();
      let cursor: string | null = null;
      onRows(0);
      do {
        const page: TransactionPage = await send(
          api.transactions.$get(
            { query: { ...query, limit: pageSize, ...(cursor && { cursor }) } },
            { init },
          ),
        );
        for (const row of page.items) found.set(row.id, row);
        cursor = page.nextCursor;
        onRows(found.size);
      } while (cursor);
      const rows = [...found.values()];
      const totals = await send(api.transactions.totals.$get({ query: params }, { init }));
      // A change between two requests can move a row past both of them. It is asked for again then.
      if (!isWhole(rows, totals)) {
        throw new Error('The transactions kept changing while they were read.');
      }
      return { rows, totals };
    },
    // It can be tens of thousands of rows, of use to nobody once the sheet is closed.
    gcTime: 0,
    structuralSharing: false,
  });
};
