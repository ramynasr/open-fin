import { keepPreviousData } from '@tanstack/react-query';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

/** What the figures of a plan are made of, besides the plan itself. */
export const planDependsOn = [
  ...(['transactions', 'accounts', 'categories', 'payees', 'recurring', 'goals'] as const),
];

/**
 * The plan of a month, or of the one that `on` is in. That day, from `useToday`, is in the key, because
 * the figures move with it.
 */
export const planQuery = (on: string, month?: string) =>
  featureQuery({
    queryKey: ['plan', 'month', month ?? null, on],
    dependsOn: planDependsOn,
    queryFn: () => send(api.plan.$get({ query: { month } })),
    placeholderData: keepPreviousData,
  });
