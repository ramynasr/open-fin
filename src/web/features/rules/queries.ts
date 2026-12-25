import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  RuleApplyRequest,
  RuleItem,
  RulePreviewRequest,
  RuleRunCounts,
  RuleUpdate,
} from '@/shared/rules';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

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

const count = (number: number, one: string, more: string) =>
  `${number.toLocaleString('en-CA')} ${number === 1 ? one : more}`;
export const countTransactions = (number: number) => count(number, 'transaction', 'transactions');

export function sayResult({ changed, partly, kept }: RuleRunCounts) {
  const stayed = partly + kept;
  toast.success(changed === 0 ? 'Nothing changed' : `${countTransactions(changed)} changed`, {
    description: stayed > 0 ? `${count(stayed, 'keeps', 'keep')} what you set by hand.` : undefined,
  });
}

/** Whether a run was refused because it would no longer do what its preview showed. */
export const isOutdated = (error: Error | null) =>
  error instanceof ApiError && error.code === 'preview_outdated';

/** The rule that takes too long for a run or its preview, if that is what went wrong. */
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

export function useChangeRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: RuleUpdate }) =>
      send(api.rules[':id'].$patch({ param: { id }, json: changes })),
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidate(client, 'rules'),
  });
}

export function useDeleteRule(onDone: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send(api.rules[':id'].$delete({ param: { id } })),
    onSuccess: onDone,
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

/** The rules as they are being put in order. A move is shown at once, and stored by `save`. */
export function useRuleOrder(loaded: RuleItem[]) {
  const client = useQueryClient();
  const [ids, setIds] = useState<string[] | null>(null);
  const rules = useMemo(() => inOrder(loaded, ids), [loaded, ids]);
  const latest = useRef({ rules, ids });
  latest.current = { rules, ids };
  const mutationKey = ['rules', 'move'];

  const { mutate } = useMutation({
    mutationKey,
    // One after another: each says which rule it comes below, as it is after the one before.
    scope: { id: mutationKey.join() },
    mutationFn: ({ id, after }: { id: string; after: string | null }) =>
      send(api.rules[':id'].move.$post({ param: { id }, json: { after } })),
    onError: (error) => toast.error(error.message),
    async onSettled() {
      if (client.isMutating({ mutationKey }) > 1) return;
      await invalidate(client, 'rules');
      if (client.isMutating({ mutationKey }) <= 1) setIds(null);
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
      const above = shown[shown.findIndex((rule) => rule.id === id) - 1];
      mutate({ id, after: above?.id ?? null });
    },
    /** Returns what puts the rules back as they are now. */
    hold() {
      const { ids: before } = latest.current;
      return () => setIds(before);
    },
  };
}
