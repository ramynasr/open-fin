import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { today } from '@/shared/dates';
import type { NetWorthAccount, NetWorthRange } from '@/shared/net-worth';
import { showSaved } from '@/web/features/accounts/queries';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export const netWorthQueryOptions = (range: NetWorthRange) =>
  featureQuery({
    // A range moves with the day, so a page left open overnight asks again.
    queryKey: ['net-worth', range, today()],
    dependsOn: ['accounts', 'transactions'],
    queryFn: () => send(api['net-worth'].$get({ query: { range } })),
  });

/**
 * Counts an account in net worth, or leaves it out: the same switch as in the menu of the account.
 * Pending until the new figures are here, so that the switch never shows the old state again.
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
    onSuccess: (account) => {
      showSaved(client, account);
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
