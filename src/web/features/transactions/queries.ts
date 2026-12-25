import {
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

/** Adds a transaction, or changes the one with this id. */
export function useSaveTransaction(id: string | undefined) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: TransactionCreate | TransactionUpdate) =>
      id
        ? send(api.transactions[':id'].$patch({ param: { id }, json }))
        : send(api.transactions.$post({ json: json as TransactionCreate })),
    onSuccess: () => void refresh(client),
  });
}

/** Names a transaction in a message. */
export const nameOf = ({ payeeName, originalDescription }: Transaction): string =>
  payeeName ?? originalDescription ?? 'The transaction';

export function useDeleteTransaction() {
  const client = useQueryClient();

  async function restore(id: string) {
    try {
      await send(api.transactions[':id'].restore.$post({ param: { id } }));
    } catch (error) {
      toast.error((error as Error).message);
    }
    await refresh(client);
  }

  return useMutation({
    mutationFn: ({ id }: Transaction) => send(api.transactions[':id'].$delete({ param: { id } })),
    onSuccess: (_, transaction) => {
      toast(`${nameOf(transaction)} is deleted`, {
        duration: 10_000,
        action: { label: 'Undo', onClick: () => void restore(transaction.id) },
      });
      void refresh(client);
    },
  });
}
