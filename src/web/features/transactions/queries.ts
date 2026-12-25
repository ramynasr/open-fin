import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { type Filter, filterToParams } from '@/shared/filters';
import type {
  sortKeys,
  Transaction,
  TransactionCreate,
  TransactionPage,
  TransactionRow,
  TransactionUpdate,
} from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export interface RegisterSort {
  id: (typeof sortKeys)[number];
  desc: boolean;
}

const pageSize = '200';
const dependsOn = ['accounts', 'categories', 'tags', 'payees', 'transfers'] as const;

/** The rows of the register, a page at a time. */
export const transactionsQuery = (filter: Filter, { id: sort, desc }: RegisterSort) => {
  const query = { ...filterToParams(filter), sort, order: desc ? 'desc' : 'asc' } as const;
  return infiniteQueryOptions({
    queryKey: ['transactions', 'list', query],
    queryFn: ({ pageParam }) =>
      send(
        api.transactions.$get({
          query: { ...query, limit: pageSize, ...(pageParam && { cursor: pageParam }) },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
    meta: { dependsOn },
  });
};

/** How many rows a filter finds, and what they add up to. */
export const totalsQuery = (filter: Filter) => {
  const query = filterToParams(filter);
  return featureQuery({
    queryKey: ['transactions', 'totals', query],
    dependsOn,
    queryFn: () => send(api.transactions.totals.$get({ query })),
    placeholderData: keepPreviousData,
  });
};

/** A change may have added a payee as well. */
const refresh = (client: QueryClient) => invalidate(client, 'transactions', 'payees');

/** Changes the rows of every list that was loaded, so that they are right before the refresh is. */
function updateRows(client: QueryClient, update: (rows: TransactionRow[]) => TransactionRow[]) {
  client.setQueriesData<InfiniteData<TransactionPage>>(
    { queryKey: ['transactions', 'list'] },
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((page) => ({ ...page, items: update(page.items) })),
      },
  );
}

/** Adds a transaction, or changes the one with this id. */
export function useSaveTransaction(id: string | undefined) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: TransactionCreate | TransactionUpdate) =>
      id
        ? send(api.transactions[':id'].$patch({ param: { id }, json }))
        : send(api.transactions.$post({ json: json as TransactionCreate })),
    onSuccess: (saved) => {
      updateRows(client, (rows) =>
        rows.map((row) => (row.id === saved.id ? merge(row, saved) : row)),
      );
      void refresh(client);
    },
  });
}

/** Which parts of a split a filter finds is not in the answer, but a save does not change them. */
const merge = (row: TransactionRow, saved: Transaction): TransactionRow => ({
  ...row,
  ...saved,
  matchedAmount: saved.parts.length > 0 ? row.matchedAmount : saved.amount,
});

/** Names a transaction in a message. */
export const nameOf = ({ payeeName, originalDescription }: Transaction): string =>
  payeeName ?? originalDescription ?? 'The transaction';

/** How long a message with a way back stays, in milliseconds. */
const undoTime = 10_000;

export function useDeleteTransaction() {
  const client = useQueryClient();

  async function restore(transaction: Transaction) {
    const { id } = transaction;
    try {
      const { unlinked } = await send(api.transactions[':id'].restore.$post({ param: { id } }));
      if (unlinked) {
        toast(
          `${nameOf(transaction)} is back, but no longer linked to its transfer: one of its sides has changed since.`,
          { duration: undoTime },
        );
      }
    } catch (error) {
      // Nothing else in the app brings a deleted transaction back.
      toast.error((error as Error).message, {
        duration: undoTime,
        action: { label: 'Try again', onClick: () => void restore(transaction) },
      });
    }
    await refresh(client);
  }

  return useMutation({
    mutationFn: ({ id }: Transaction) => send(api.transactions[':id'].$delete({ param: { id } })),
    onSuccess: (_, transaction) => {
      toast(`${nameOf(transaction)} is deleted`, {
        duration: undoTime,
        action: { label: 'Undo', onClick: () => void restore(transaction) },
      });
      updateRows(client, (rows) => rows.filter(({ id }) => id !== transaction.id));
      void refresh(client);
    },
  });
}
