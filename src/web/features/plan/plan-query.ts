import { keepPreviousData } from '@tanstack/react-query';
import { today } from '@/shared/dates';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

/** What the figures of a plan are made of, besides the plan itself. */
export const planDependsOn = [
  ...(['transactions', 'accounts', 'categories', 'payees', 'recurring', 'goals'] as const),
];

/** The plan of a month, or of this one. The day is in the key, because the figures move with it. */
export const planQuery = (month?: string) =>
  featureQuery({
    queryKey: ['plan', 'month', month ?? null, today()],
    dependsOn: planDependsOn,
    queryFn: () => send(api.plan.$get({ query: { month } })),
    placeholderData: keepPreviousData,
  });
