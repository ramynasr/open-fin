import {
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { today } from '@/shared/dates';
import type { PlanDrill } from '@/shared/plan';
import type {
  ItemCreate,
  ItemMonthUpdate,
  ItemUpdate,
  MarkUpdate,
  MonthUpdate,
  SettingsUpdate,
} from '@/shared/plan-api';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { useIsHere } from '@/web/lib/use-is-here';

const dependsOn = [
  ...(['transactions', 'accounts', 'categories', 'payees', 'recurring', 'goals'] as const),
];

/** The plan of a month, or of this one. The day is in the key, because the figures move with it. */
export const planQuery = (month?: string) =>
  featureQuery({
    queryKey: ['plan', 'month', month ?? null, today()],
    dependsOn,
    queryFn: () => send(api.plan.$get({ query: { month } })),
    placeholderData: keepPreviousData,
  });

/** The lines behind one figure, page by page. */
export const planLinesOptions = (month: string, { currency, section, key }: PlanDrill) => {
  const query = { month, currency, section, key };
  return infiniteQueryOptions({
    queryKey: ['plan', 'lines', query, today()],
    meta: { dependsOn },
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      send(api.plan.lines.$get({ query: { ...query, cursor: pageParam } })),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
};

/** An answer that is still on its way was made before the change, and would bring that back. */
async function refresh(client: QueryClient, ...also: 'transactions'[]) {
  await client.cancelQueries({ queryKey: ['plan'] });
  await invalidate(client, 'plan', ...also);
}

const item = api.plan.items[':id'];

/** What a form or a menu of the page can change. `done` is said once it is, and `failed` when not. */
export type Change = { done: string; failed: string } & (
  | { kind: 'add'; json: ItemCreate }
  | { kind: 'edit'; id: string; json: ItemUpdate }
  | { kind: 'end'; id: string; month: string; version: string }
  | { kind: 'month'; id: string; month: string; json: ItemMonthUpdate }
  | { kind: 'income'; month: string; json: MonthUpdate }
  | { kind: 'settings'; json: SettingsUpdate }
  | { kind: 'mark'; transactionId: string; json: MarkUpdate }
);

function request(change: Change): Promise<unknown> {
  switch (change.kind) {
    case 'add':
      return send(api.plan.items.$post({ json: change.json }));
    case 'edit':
      return send(item.$patch({ param: { id: change.id }, json: change.json }));
    case 'end': {
      const { id, month, version } = change;
      return send(item.$delete({ param: { id }, json: { month, version } }));
    }
    case 'month': {
      const { id, month, json } = change;
      return send(item.months[':month'].$patch({ param: { id, month }, json }));
    }
    case 'income':
      return send(
        api.plan.months[':month'].$patch({ param: { month: change.month }, json: change.json }),
      );
    case 'settings':
      return send(api.plan.settings.$put({ json: change.json }));
    case 'mark':
      return send(
        api.plan.transactions[':id'].$put({
          param: { id: change.transactionId },
          json: change.json,
        }),
      );
  }
}

/**
 * Sends a change of the plan. With `onDone` it is for a dialog, which closes and shows itself why
 * something was refused. Without, it waits until the page shows the change, so that nothing is done
 * twice to a row that shows what it was. A refusal refreshes the page too: it is usually out of date.
 */
export function usePlanChange(onDone?: () => void) {
  const client = useQueryClient();
  const isHere = useIsHere();
  return useMutation({
    mutationFn: request,
    onSuccess(_, { done, kind }) {
      toast.success(done);
      onDone?.();
      const isShown = kind === 'mark' ? refresh(client, 'transactions') : refresh(client);
      return onDone ? undefined : isShown;
    },
    onError({ message }, { failed }) {
      if (!onDone || !isHere()) toast.error(`${failed}. ${message}`);
      void refresh(client);
    },
  });
}
