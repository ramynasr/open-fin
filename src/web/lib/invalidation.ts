import type { QueryClient } from '@tanstack/react-query';

/**
 * What else is out of date once a feature's records change: feature key to query keys. A feature
 * adds its line here, and its own key to the lines of the features it reads from.
 */
const dependents = {
  accounts: ['reference'],
  categories: ['reference'],
  tags: ['reference'],
  payees: ['reference'],
  // Payees come with how often they are used.
  transactions: ['reference'],
} satisfies Record<string, readonly string[]>;

/** Call this after every change: `onSuccess: () => invalidate(queryClient, 'tags')`. */
export async function invalidate(client: QueryClient, feature: keyof typeof dependents) {
  const keys = [feature, ...dependents[feature]];
  await Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] })));
}
