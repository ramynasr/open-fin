import { changesHeader, unsureState } from '@/shared/data';
import type {
  RegisterFilter,
  TransactionPage,
  TransactionRow,
  TransactionTotals,
} from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { dependsOn, paramsOf, type RegisterSort } from './queries';

/** The most that the server gives at once. */
const pageSize = '500';

/** Said once the query has been tried again several times. */
const keptChanging = 'The transactions kept changing while they were read.';

/** Whether these are all the rows that the totals are of, as they were then. */
function isWhole(rows: TransactionRow[], { count, currencies }: TransactionTotals): boolean {
  const sums = new Map<string, number>();
  for (const { currency, matchedAmount } of rows) {
    sums.set(currency, (sums.get(currency) ?? 0) + matchedAmount);
  }
  return rows.length === count && currencies.every((row) => sums.get(row.currency) === row.net);
}

/**
 * Every row that a filter finds, in order, with what they add up to: all of it as it was at one moment, or
 * an error. `day` is the day that its dates go by. `onRows` is told how many rows there are so far.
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
      /** The state of the records in the first answer. */
      let state: string | null | undefined;
      /**
       * A change between two answers can move a row past both, or make other balances than those that were
       * read, also when the row that changed is not in the list. The list is asked for anew then.
       */
      const checkState = ({ headers }: Pick<Response, 'headers'>) => {
        const said = headers.get(changesHeader);
        if (state === undefined) state = said;
        else if (said !== state || said === unsureState) throw new Error(keptChanging);
      };
      onRows(0);
      do {
        const asked = api.transactions.$get(
          { query: { ...query, limit: pageSize, ...(cursor && { cursor }) } },
          { init },
        );
        const page: TransactionPage = await send(asked);
        checkState(await asked);
        for (const row of page.items) found.set(row.id, row);
        cursor = page.nextCursor;
        onRows(found.size);
      } while (cursor);
      const rows = [...found.values()];
      const asked = api.transactions.totals.$get({ query: params }, { init });
      const totals = await send(asked);
      checkState(await asked);
      if (!isWhole(rows, totals)) throw new Error(keptChanging);
      return { rows, totals };
    },
    // It can be tens of thousands of rows, of use to nobody once the sheet is closed.
    gcTime: 0,
    structuralSharing: false,
  });
};
