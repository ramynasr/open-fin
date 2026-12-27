import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Account } from '@/shared/accounts';
import type { NetWorth, NetWorthAccount, NetWorthRange } from '@/shared/net-worth';
import { showSaved } from '@/web/features/accounts/queries';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

/** `on` is the day from `useToday`. */
export const netWorthQueryOptions = (on: string, range: NetWorthRange) =>
  featureQuery({
    // A range moves with the day, so a page left open overnight asks again.
    queryKey: ['net-worth', range, on],
    dependsOn: ['accounts', 'transactions'],
    queryFn: () => send(api['net-worth'].$get({ query: { range } })),
  });

const withSaved = (data: NetWorth, { id, excludeFromNetWorth }: Account): NetWorth => ({
  ...data,
  currencies: data.currencies.map((section) => ({
    ...section,
    accounts: section.accounts.map((account) =>
      account.id === id ? { ...account, counted: !excludeFromNetWorth } : account,
    ),
  })),
});

/**
 * Counts an account in net worth, or leaves it out: the same switch as in the menu of the account.
 * Pending until the new figures are here, or could not be had. The switch stays as it was saved in
 * either case, because it is changed in what is kept as well.
 */
export function useCounted({ id: accountId, counted }: Pick<NetWorthAccount, 'id' | 'counted'>) {
  const client = useQueryClient();
  const { mutate, isPending, variables } = useMutation({
    mutationFn: (counted: boolean) =>
      send(
        api.accounts[':accountId'].$patch({
          param: { accountId },
          json: { excludeFromNetWorth: !counted },
        }),
      ),
    onSuccess: async (account) => {
      showSaved(client, account);
      const all = { queryKey: ['net-worth'] };
      // An answer that is on its way can be from before the change.
      await client.cancelQueries(all);
      // Another range has the old sums, so it is asked for again when it is chosen.
      client.removeQueries({ ...all, type: 'inactive' });
      client.setQueriesData<NetWorth>(all, (data) => data && withSaved(data, account));
      return invalidate(client, 'accounts', 'reference');
    },
    onError: (error) => toast.error(error.message),
  });
  return {
    counted: isPending ? variables : counted,
    /** A press while the last one is on its way does nothing. */
    setCounted: (next: boolean) => {
      if (!isPending) mutate(next);
    },
  };
}
