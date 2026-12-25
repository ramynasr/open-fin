import { keepPreviousData, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import type {
  Account,
  AccountGroup,
  AccountOrder,
  AccountUpdate,
  BalanceCorrection,
} from '@/shared/accounts';
import type { DateRange } from '@/shared/dates';
import { api, send } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { focusPage } from './use-kept-focus';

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

/** What a change that takes an account out of the lists, or puts it back, is called. */
function describeChange({ hidden, closed }: AccountUpdate): string | null {
  if (hidden !== undefined) return hidden ? 'is hidden' : 'is no longer hidden';
  if (closed !== undefined) return closed ? 'is closed' : 'is open again';
  return null;
}

/** Changes a switch of an account, and offers to undo what takes it out of the lists. */
export function useUpdateAccount({ id: accountId, name }: Pick<Account, 'id' | 'name'>) {
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (json: AccountUpdate) =>
      send(api.accounts[':accountId'].$patch({ param: { accountId }, json })),
    onSuccess: (_, changes) => {
      const message = describeChange(changes);
      const undo = changes.hidden ? { hidden: false } : changes.closed ? { closed: false } : null;
      if (message) {
        toast.success(`${name} ${message}`, {
          // Long enough to reach the button with the keyboard.
          duration: undo ? 10_000 : undefined,
          action: undo && {
            label: 'Undo',
            onClick: () => {
              update.mutate(undo);
              // The button goes with the message.
              focusPage();
            },
          },
        });
      }
      return invalidate(client, 'accounts', 'reference');
    },
    onError: showError,
  });
  return update;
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
    mutationFn: ({ id }: BalanceCorrection) =>
      send(api.accounts[':accountId'].corrections[':id'].$delete({ param: { accountId, id } })),
    onSuccess: (_, { date }) => {
      toast.success(`The correction of ${formatDate(date)} is removed`);
      return invalidate(client, 'accounts');
    },
    onError: showError,
  });
}

type Orders = Partial<Record<AccountOrder['kind'], string[]>>;

/** Accounts that the order does not name, because they are new, come last. */
function inOrder(group: AccountGroup, ids: string[] | undefined): AccountGroup {
  if (!ids) return group;
  const place = ({ id }: Account) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
  return { ...group, accounts: group.accounts.toSorted((a, b) => place(a) - place(b)) };
}

/**
 * `place` shows a group in another order at once, and `save` stores it. Until the list has loaded
 * with that order, `arrange` puts it over whatever list arrives, so that nothing moves back.
 */
export function useReorder() {
  const client = useQueryClient();
  const [orders, setOrders] = useState<Orders>({});
  const { mutate } = useMutation({
    // One after another, so that the last order sent is the one that stays.
    scope: { id: 'accounts.order' },
    mutationFn: (json: AccountOrder) => send(api.accounts.order.$put({ json })),
    onError: showError,
    onSettled: (_data, _error, { kind, accountIds }) => {
      // Not waited for, so that the next order can be sent. A newer one stays.
      void invalidate(client, 'accounts', 'reference').then(() =>
        setOrders((current) =>
          current[kind] === accountIds ? { ...current, [kind]: undefined } : current,
        ),
      );
    },
  });
  return {
    arrange: (groups: AccountGroup[]) => groups.map((group) => inOrder(group, orders[group.kind])),
    orders,
    place: (kind: AccountOrder['kind'], ids: string[]) => setOrders({ ...orders, [kind]: ids }),
    save(kind: AccountOrder['kind']) {
      const accountIds = orders[kind];
      if (accountIds) mutate({ kind, accountIds });
    },
  };
}
