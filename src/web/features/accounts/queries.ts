import { keepPreviousData, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AccountKind, AccountList, AccountOrder, AccountUpdate } from '@/shared/accounts';
import type { DateRange } from '@/shared/dates';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export const accountsQuery = (showHidden: boolean) =>
  featureQuery({
    queryKey: ['accounts', 'list', showHidden],
    dependsOn: ['transactions'],
    queryFn: () => send(api.accounts.$get({ query: showHidden ? { include: 'hidden' } : {} })),
    placeholderData: keepPreviousData,
  });

/** Use it under a `key` of the account, or the balances of the one before show while it loads. */
export const accountQuery = (accountId: string, range: Partial<DateRange>) =>
  featureQuery({
    queryKey: ['accounts', 'detail', accountId, range],
    dependsOn: ['transactions'],
    queryFn: () => send(api.accounts[':accountId'].$get({ param: { accountId }, query: range })),
    placeholderData: keepPreviousData,
  });

const showError = (error: Error) => toast.error(error.message);

export function useUpdateAccount(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: AccountUpdate) =>
      send(api.accounts[':accountId'].$patch({ param: { accountId }, json })),
    onSuccess: () => invalidate(client, 'accounts', 'reference'),
    onError: showError,
  });
}

/** `onDeleted` leaves a page about the account, before that page would ask for it again. */
export function useDeleteAccount(accountId: string, onDeleted?: () => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      send(api.accounts[':accountId'].$delete({ param: { accountId }, json: { name } })),
    onSuccess: async (_, name) => {
      toast.success(`${name} is deleted`);
      await onDeleted?.();
      client.removeQueries({ queryKey: ['accounts', 'detail', accountId] });
      // Everything the database removes along with an account, or that names one.
      await invalidate(
        client,
        ...(['accounts', 'reference', 'transactions', 'transfers', 'payees', 'tags'] as const),
        ...(['categories', 'imports', 'sync', 'recurring', 'goals', 'refunds'] as const),
      );
    },
    onError: showError,
  });
}

export function useRemoveCorrection(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      send(api.accounts[':accountId'].corrections[':id'].$delete({ param: { accountId, id } })),
    onSuccess: () => invalidate(client, 'accounts'),
    onError: showError,
  });
}

/** The list with one account at another place in its group. */
export function withMoved(list: AccountList, kind: AccountKind, id: string, to: number) {
  const groups = list.groups.map((group) => {
    const moved = group.accounts.find((account) => account.id === id);
    if (group.kind !== kind || !moved) return group;
    const others = group.accounts.filter((account) => account !== moved);
    return { ...group, accounts: others.toSpliced(to, 0, moved) };
  });
  return { ...list, groups };
}

/** `place` moves an account on screen at once, `save` then stores the order its group has. */
export function useReorder(showHidden: boolean) {
  const client = useQueryClient();
  const { queryKey } = accountsQuery(showHidden);
  const mutationKey = ['accounts', 'order'];
  const { mutate } = useMutation({
    mutationKey,
    // One after another, so that the last order sent is the one that stays.
    scope: { id: 'accounts.order' },
    mutationFn: (json: AccountOrder) => send(api.accounts.order.$put({ json })),
    onError: showError,
    onSettled: () => {
      // An answer from in between would undo the moves still waiting to be saved.
      if (client.isMutating({ mutationKey }) === 1)
        return invalidate(client, 'accounts', 'reference');
    },
  });
  return {
    place(kind: AccountKind, id: string, to: number) {
      void client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, (list) => list && withMoved(list, kind, id, to));
    },
    save(kind: AccountKind) {
      const group = client.getQueryData(queryKey)?.groups.find((item) => item.kind === kind);
      if (group) mutate({ kind, accountIds: group.accounts.map(({ id }) => id) });
    },
  };
}
