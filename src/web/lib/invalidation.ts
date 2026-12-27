import {
  type DefaultError,
  type Query,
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
      /** Nothing waits for it after a change to another feature. */
      isBackground?: boolean;
    };
  }
}

/** Starts with the name of the feature the query belongs to. */
type FeatureKey = readonly [feature: Feature, ...rest: unknown[]];

/**
 * `queryOptions` for a feature. `dependsOn` names the other features whose records the answer is
 * made from: a change to one of them makes this query out of date. Give an empty list for none.
 * `isBackground` is for what every page has, such as the bell: it is asked for again too, but a form that
 * waits until the figures are fresh does not wait for it.
 */
export function featureQuery<Answer, Data = Answer, const Key extends FeatureKey = FeatureKey>({
  dependsOn,
  isBackground = false,
  ...options
}: Omit<UnusedSkipTokenOptions<Answer, DefaultError, Data, Key>, 'meta'> & {
  dependsOn: readonly Feature[];
  isBackground?: boolean;
}) {
  return queryOptions<Answer, DefaultError, Data, Key>({
    ...options,
    meta: { dependsOn, isBackground },
  } as UnusedSkipTokenOptions<Answer, DefaultError, Data, Key>);
}

/**
 * Marks as out of date what the named features show, and every query that depends on them. Call it
 * after each change: `onSuccess: () => invalidate(queryClient, 'tags')`. Done once those on the page
 * have their new answer, or have failed.
 */
export const invalidate = (
  client: QueryClient,
  ...changed: [Feature, ...Feature[]]
): Promise<void> => invalidateExcept(client, () => false, ...changed);

/** `invalidate` without the queries that show the change already, of which `isUpToDate` is true. */
export function invalidateExcept(
  client: QueryClient,
  isUpToDate: (query: Query) => boolean,
  ...changed: [Feature, ...Feature[]]
): Promise<void> {
  const isChanged = (name: unknown) => changed.includes(name as Feature);
  const isOutOfDate = (query: Query) =>
    [query.queryKey[0], ...(query.meta?.dependsOn ?? [])].some(isChanged) && !isUpToDate(query);
  const isBackground = ({ queryKey: [feature], meta }: Query) =>
    meta?.isBackground === true && !isChanged(feature);
  void client.invalidateQueries({
    predicate: (query) => isOutOfDate(query) && isBackground(query),
  });
  return client.invalidateQueries({
    predicate: (query) => isOutOfDate(query) && !isBackground(query),
  });
}
