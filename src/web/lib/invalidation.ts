import {
  type DefaultError,
  type QueryClient,
  queryOptions,
  type UnusedSkipTokenOptions,
} from '@tanstack/react-query';
import type { Feature } from '@/shared/features';

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: {
      /** The other features whose records the answer is made from. */
      dependsOn?: readonly Feature[];
    };
  }
}

/** Starts with the name of the feature the query belongs to. */
type FeatureKey = readonly [feature: Feature, ...rest: unknown[]];

/**
 * `queryOptions` for a feature. `dependsOn` names the other features whose records the answer is
 * made from: a change to one of them makes this query out of date. Give an empty list for none.
 */
export function featureQuery<Answer, Data = Answer, const Key extends FeatureKey = FeatureKey>({
  dependsOn,
  ...options
}: Omit<UnusedSkipTokenOptions<Answer, DefaultError, Data, Key>, 'meta'> & {
  dependsOn: readonly Feature[];
}) {
  return queryOptions<Answer, DefaultError, Data, Key>({
    ...options,
    meta: { dependsOn },
  } as UnusedSkipTokenOptions<Answer, DefaultError, Data, Key>);
}

/**
 * Marks as out of date what the named features show, and every query that depends on them. Call it
 * after each change: `onSuccess: () => invalidate(queryClient, 'tags')`.
 */
export function invalidate(
  client: QueryClient,
  ...changed: [Feature, ...Feature[]]
): Promise<void> {
  return client.invalidateQueries({
    predicate: ({ queryKey: [feature], meta }) =>
      [feature, ...(meta?.dependsOn ?? [])].some((name) => changed.includes(name as Feature)),
  });
}
