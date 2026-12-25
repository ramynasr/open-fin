import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addDays } from '@/shared/dates';
import type { Goal, GoalUpdate } from '@/shared/goals';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { today } from '@/web/lib/today';

export const goalsQuery = featureQuery({
  queryKey: ['goals', 'list'],
  dependsOn: ['accounts', 'transactions'],
  queryFn: () => send(api.goals.$get()),
});

export const goalQuery = (goalId: string) =>
  featureQuery({
    queryKey: ['goals', 'detail', goalId],
    dependsOn: ['accounts', 'transactions', 'payees'],
    queryFn: () => send(api.goals[':goalId'].$get({ param: { goalId } })),
  });

/** What an entry can go with: the latest transactions of the last 90 days. */
export const recentTransactionsQuery = () => {
  const date = `${addDays(today(), -90)}..${today()}`;
  return featureQuery({
    queryKey: ['transactions', 'recent', date],
    dependsOn: ['accounts', 'payees'],
    queryFn: () => send(api.transactions.$get({ query: { date, limit: '500' } })),
  });
};

/** The goal or the entry was deleted elsewhere: what the page still shows of it is not so any more. */
function refreshIfGone(client: QueryClient, error: Error) {
  if (error instanceof ApiError && error.status === 404) void invalidate(client, 'goals');
}

/** Sends a change to a goal or its entries: `change.mutate(() => send(…))`. */
export function useGoalChange(onDone?: () => void | Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    onSuccess: async () => {
      await onDone?.();
      void invalidate(client, 'goals');
    },
    onError: (error) => {
      refreshIfGone(client, error);
      // A form shows the error itself.
      if (!onDone) toast.error(error.message);
    },
  });
}

const statusTexts = {
  active: 'is open again',
  completed: 'is completed',
  archived: 'is archived',
} as const;

export function useGoalStatus({ id: goalId, name }: Pick<Goal, 'id' | 'name'>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (status: NonNullable<GoalUpdate['status']>) =>
      send(api.goals[':goalId'].$patch({ param: { goalId }, json: { status } })),
    onSuccess: ({ status }) => {
      toast.success(`${name} ${statusTexts[status]}`);
      return invalidate(client, 'goals');
    },
    onError: (error) => {
      refreshIfGone(client, error);
      toast.error(error.message);
    },
  });
}
