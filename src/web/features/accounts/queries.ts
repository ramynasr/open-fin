import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  type Account,
  type AccountDetail,
  type AccountGroup,
  type AccountList,
  type AccountOrder,
  type AccountUpdate,
  type BalanceCorrection,
  groupAccounts,
} from '@/shared/accounts';
import type { DateRange } from '@/shared/dates';
import { api, send } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { preferencesQuery } from '@/web/lib/preferences';
import { focusPage } from './use-kept-focus';

export const accountsQuery = (showHidden: boolean) =>
  featureQuery({
    queryKey: ['accounts', 'list', showHidden],
    dependsOn: ['transactions', 'goals', 'refunds'],
    queryFn: () => send(api.accounts.$get({ query: showHidden ? { include: 'hidden' } : {} })),
    placeholderData: keepPreviousData,
  });

export const accountQuery = (accountId: string, range: Partial<DateRange>) =>
  featureQuery({
    queryKey: ['accounts', 'detail', accountId, range],
    dependsOn: ['transactions', 'goals', 'refunds'],
    queryFn: () => send(api.accounts[':accountId'].$get({ param: { accountId }, query: range })),
  });

function changeLists(
  client: QueryClient,
  change: (list: AccountList, all: boolean) => AccountList,
) {
  for (const showHidden of [false, true]) {
    const { queryKey } = accountsQuery(showHidden);
    client.setQueryData(queryKey, (list) => list && change(list, showHidden));
  }
}

const isOut = (account: Account | null) => account !== null && (account.closed || account.hidden);

/** The list with an account as it is now, or without it. It gets its trend with the next answer. */
function withSaved(
  client: QueryClient,
  list: AccountList,
  id: string,
  saved: Account | null,
  all: boolean,
) {
  const accounts = list.groups.flatMap((group) => group.accounts);
  const old = accounts.find((account) => account.id === id);
  if (!old) return list;
  const shown = saved && (all || !isOut(saved)) ? [{ ...saved, trend: old.trend }] : [];
  const next =
    saved?.kind === old.kind
      ? accounts.flatMap((account) => (account === old ? shown : account))
      : // The server puts it at the end of its new group.
        [...accounts.filter((account) => account !== old), ...shown];
  const hiddenCount = list.hiddenCount - Number(isOut(old)) + Number(isOut(saved));
  const { currency } = client.getQueryData(preferencesQuery.queryKey) ?? {};
  return { groups: groupAccounts(next, currency), hiddenCount };
}

/** Shows the answer to a save at once, whether or not the pages can load again. */
export function showSaved(client: QueryClient, account: Account) {
  changeLists(client, (list, all) => withSaved(client, list, account.id, account, all));
  client.setQueriesData<AccountDetail>(
    { queryKey: ['accounts', 'detail', account.id] },
    (detail) => detail && { ...detail, account },
  );
}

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
    onSuccess: (account, changes) => {
      showSaved(client, account);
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
      void invalidate(client, 'accounts', 'reference');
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
      changeLists(client, (list, all) => withSaved(client, list, accountId, null, all));
      // Everything the database removes along with an account, or that names one.
      void invalidate(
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

/** Dismisses the reminder to import into an account, as it is shown. */
export function useDismissReminder({ id, imported }: Account) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      send(
        api.imports.reminders[':id'].$put({
          param: { id },
          json: { through: imported?.through ?? '' },
        }),
      ),
    onSuccess: () => {
      // The button goes, and would take the focus with it.
      focusPage();
      void invalidate(client, 'accounts');
    },
    onError: showError,
  });
}

type Orders = Partial<Record<AccountOrder['kind'], string[]>>;

/** The order need not name every account. The others keep their place, as on the server. */
function inOrder(group: AccountGroup, ids: string[] | undefined): AccountGroup {
  if (!ids) return group;
  const named = group.accounts.filter(({ id }) => ids.includes(id));
  const next = named.toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).values();
  const accounts = group.accounts.map((account) =>
    named.includes(account) ? (next.next().value ?? account) : account,
  );
  return { ...group, accounts };
}

/**
 * The loaded groups, in the order the owner is giving them. `place` shows a group in another order
 * at once and `save` stores it. Until then that order goes over whatever list arrives, so that
 * nothing moves back during a drag.
 */
export function useReorder(loaded: AccountGroup[]) {
  const client = useQueryClient();
  const [orders, setOrders] = useState<Orders>({});
  const groups = useMemo(
    () => loaded.map((group) => inOrder(group, orders[group.kind])),
    [loaded, orders],
  );
  const latest = useRef({ groups, orders });
  latest.current = { groups, orders };
  const place = (kind: AccountOrder['kind'], ids: string[] | undefined) =>
    setOrders((current) => ({ ...current, [kind]: ids }));
  /** The orders that are being saved. */
  const saving = useRef(new Set<string[]>());

  const { mutate } = useMutation({
    // One after another, so that the last order sent is the one that stays.
    scope: { id: 'accounts.order' },
    mutationFn: (json: AccountOrder) => send(api.accounts.order.$put({ json })),
    onSuccess: (_, { kind, accountIds }) =>
      changeLists(client, (list) => ({
        ...list,
        groups: list.groups.map((group) =>
          group.kind === kind ? inOrder(group, accountIds) : group,
        ),
      })),
    onError: showError,
    onSettled: (_data, _error, { kind, accountIds }) => {
      saving.current.delete(accountIds);
      // A newer order stays.
      setOrders((current) =>
        current[kind] === accountIds ? { ...current, [kind]: undefined } : current,
      );
      // Not waited for, so that the next order can be sent.
      void invalidate(client, 'accounts', 'reference');
    },
  });
  function store(kind: AccountOrder['kind'], accountIds: string[]) {
    place(kind, accountIds);
    saving.current.add(accountIds);
    mutate({ kind, accountIds });
  }

  return {
    groups,
    place,
    /** Stores the order on screen, which leaves out what was deleted in the meantime. */
    save(kind: AccountOrder['kind']) {
      const group = latest.current.groups.find((item) => item.kind === kind);
      if (group)
        store(
          kind,
          group.accounts.map(({ id }) => id),
        );
    },
    /** Returns what puts the group back in the order it has now. */
    hold(kind: AccountOrder['kind']) {
      const before = latest.current.orders[kind];
      // By then it may be saved or refused, and the list has what is stored.
      return () => place(kind, before && saving.current.has(before) ? before : undefined);
    },
  };
}
