import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { RuleApplyRequest, RuleItem, RulePreviewRequest, RuleRunCounts } from '@/shared/rules';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { plural } from '../records/parts';

/** What a rule refers to. Deleting one of these can leave a rule with a problem. */
const records = ['accounts', 'categories', 'tags', 'payees'] as const;

export const rulesQuery = featureQuery({
  queryKey: ['rules', 'list'],
  dependsOn: [...records, 'transactions'],
  queryFn: () => send(api.rules.$get()),
});

/** What a run would do. It changes nothing, and its body is too large for a URL. */
export const previewQuery = (request: RulePreviewRequest) =>
  featureQuery({
    queryKey: ['rules', 'preview', request],
    dependsOn: [...records, 'transactions', 'transfers'],
    queryFn: ({ signal }) => send(api.rules.preview.$post({ json: request }, { init: { signal } })),
    placeholderData: keepPreviousData,
    // Each keystroke in the form makes another.
    gcTime: 10_000,
  });

/** A run changes transactions, and can add payees. */
export const refreshAfterRun = (client: QueryClient) =>
  invalidate(client, 'rules', 'transactions', 'payees', 'reference');

export const countTransactions = (number: number) => plural(number, 'transaction');

export function sayResult({ changed, partly, kept }: RuleRunCounts) {
  const stayed = partly + kept;
  toast.success(changed === 0 ? 'Nothing changed' : `${countTransactions(changed)} changed`, {
    description:
      stayed > 0 ? `${plural(stayed, 'keeps', 'keep')} what you set by hand.` : undefined,
  });
}

/** Whether a run was refused because it would no longer do what its preview showed. */
export const isOutdated = (error: Error | null) =>
  error instanceof ApiError && error.code === 'preview_outdated';

/** The rule that takes too long to be run or previewed itself, if that is what went wrong. */
export function slowRule(error: Error | null): string | null {
  if (!(error instanceof ApiError) || error.code !== 'rule_too_slow') return null;
  const { ruleId } = (error.details ?? {}) as { ruleId?: string };
  return ruleId ?? '';
}

export function useApplyRules() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: RuleApplyRequest) => send(api.rules.apply.$post({ json })),
    onSuccess: sayResult,
    // Also after a refusal, which says that the preview is out of date.
    onSettled: () => void refreshAfterRun(client),
  });
}

/** Changes the rules of the list that is loaded, so that they are right before the refresh is. */
const updateList = (client: QueryClient, update: (rules: RuleItem[]) => RuleItem[]) =>
  client.setQueryData(rulesQuery.queryKey, (rules) => rules && update(rules));

/** Turns a rule on or off. It shows at once, also while others are being saved. */
export function useSwitchRule() {
  const client = useQueryClient();
  const mutationKey = ['rules', 'switch'];
  const show = (id: string, enabled: boolean) =>
    updateList(client, (rules) =>
      rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)),
    );
  return useMutation({
    mutationKey,
    // One after the other, so that a rule ends up as it was left.
    scope: { id: mutationKey.join() },
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      send(api.rules[':id'].$patch({ param: { id }, json: { enabled } })),
    async onMutate({ id, enabled }) {
      // A list that is on its way would bring the old value back.
      await client.cancelQueries({ queryKey: rulesQuery.queryKey });
      show(id, enabled);
    },
    onError(error, { id, enabled }) {
      show(id, !enabled);
      toast.error(error.message);
    },
    onSettled() {
      // Before the last one is saved, the answer would still have the old value of that one.
      if (client.isMutating({ mutationKey }) === 1) void invalidate(client, 'rules');
    },
  });
}

export function useDeleteRule(onDone: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; title: string }) =>
      send(api.rules[':id'].$delete({ param: { id } })),
    onSuccess(_, { title }) {
      toast.success(`${title} is deleted`);
      onDone();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidate(client, 'rules'),
  });
}

const inOrder = (rules: RuleItem[], ids: string[] | null) => {
  if (!ids) return rules;
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const placed = ids.flatMap((id) => byId.get(id) ?? []);
  return [...placed, ...rules.filter(({ id }) => !ids.includes(id))];
};

/**
 * The rules as they are being put in order. `place` shows a rule elsewhere at once and `save` stores
 * that. Until then that order goes over whatever list arrives, so that nothing moves back during a
 * drag, also when an earlier move is saved meanwhile. `useReorder` does the same for accounts.
 */
export function useRuleOrder(loaded: RuleItem[]) {
  const client = useQueryClient();
  const [ids, setIds] = useState<string[] | null>(null);
  const rules = useMemo(() => inOrder(loaded, ids), [loaded, ids]);
  const latest = useRef({ rules, ids });
  latest.current = { rules, ids };
  /** The orders that are being saved. */
  const saving = useRef(new Set<string[]>());

  const { mutate } = useMutation({
    // One after another: each says which rule it comes below, as it is after the one before.
    scope: { id: 'rules.move' },
    mutationFn: ({ id, after }: { id: string; after: string | null; order: string[] }) =>
      send(api.rules[':id'].move.$post({ param: { id }, json: { after } })),
    async onSuccess(_, { order }) {
      // A list that is on its way would bring the old order back.
      await client.cancelQueries({ queryKey: rulesQuery.queryKey });
      updateList(client, (rules) => inOrder(rules, order));
    },
    onError: (error) => toast.error(error.message),
    onSettled(_data, _error, { order }) {
      saving.current.delete(order);
      // A newer order stays.
      setIds((current) => (current === order ? null : current));
      // Not waited for, so that the next move can be sent.
      if (saving.current.size === 0) void invalidate(client, 'rules');
    },
  });

  return {
    rules,
    /** Shows a rule at another place, from 0. */
    place(id: string, position: number) {
      const others = latest.current.rules.map((rule) => rule.id).filter((other) => other !== id);
      setIds(others.toSpliced(position, 0, id));
    },
    save(id: string) {
      const shown = latest.current.rules;
      const order = shown.map((rule) => rule.id);
      setIds(order);
      saving.current.add(order);
      mutate({ id, after: order[order.indexOf(id) - 1] ?? null, order });
    },
    /** Returns what puts the rules back as they are now. */
    hold() {
      const { ids: before } = latest.current;
      // By then it may be saved, and is the order of the list.
      return () => setIds(before && saving.current.has(before) ? before : null);
    },
  };
}
