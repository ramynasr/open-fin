import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, expectTypeOf, it } from 'vitest';
import type { Feature } from '@/shared/features';
import { featureQuery, invalidate } from './invalidation';
import { referenceQueryOptions } from './reference';

const query = (key: [Feature, ...unknown[]], dependsOn: Feature[]) =>
  featureQuery({ queryKey: key, dependsOn, queryFn: () => key.length });

async function setUp() {
  const client = new QueryClient();
  const queries = {
    list: query(['transactions', 'list', { page: 2 }], ['payees']),
    overview: query(['overview'], ['transactions', 'accounts']),
    goals: query(['goals'], []),
  };
  for (const options of Object.values(queries)) await client.fetchQuery(options);
  // A query without the helper takes part under its own key.
  client.setQueryData(['payees', 'one'], 1);
  const outOfDate = () =>
    client
      .getQueryCache()
      .getAll()
      .filter(({ state }) => state.isInvalidated)
      .map(({ queryKey }) => queryKey[0]);
  return { client, outOfDate };
}

it('marks what a feature shows and what depends on it, and nothing else', async () => {
  const { client, outOfDate } = await setUp();
  await invalidate(client, 'transactions');
  expect(outOfDate()).toEqual(['transactions', 'overview']);
});

it('waits for no query in the background, unless its own feature changed', async () => {
  const client = new QueryClient();
  const answer = Promise.withResolvers<number>();
  let asked = 0;
  const bell = featureQuery({
    queryKey: ['notifications', 'unread'],
    dependsOn: ['transactions'],
    isBackground: true,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: () => {
      asked += 1;
      return asked === 1 ? 0 : answer.promise;
    },
  });
  await client.fetchQuery(bell);
  const stop = new QueryObserver(client, bell).subscribe(() => {});
  await invalidate(client, 'transactions');
  expect(asked, 'it is asked again all the same').toBe(2);
  let isDone = false;
  const own = invalidate(client, 'notifications').then(() => {
    isDone = true;
  });
  await new Promise((resolve) => setTimeout(resolve));
  expect(isDone).toBe(false);
  answer.resolve(1);
  await own;
  stop();
});

it('takes several features at once', async () => {
  const { client, outOfDate } = await setUp();
  await invalidate(client, 'accounts', 'payees');
  expect(outOfDate()).toEqual(['transactions', 'overview', 'payees']);
});

it('marks the reference lists after a change to anything they hold', async () => {
  for (const feature of ['accounts', 'categories', 'tags', 'payees', 'transactions'] as const) {
    const client = new QueryClient();
    // An observer gives the query its options, as a page does.
    new QueryObserver(client, { ...referenceQueryOptions, enabled: false });
    client.setQueryData(referenceQueryOptions.queryKey, {
      accounts: [],
      categories: [],
      tags: [],
      payees: [],
      defaultCurrency: 'CAD',
    });
    await invalidate(client, feature);
    expect(client.getQueryState(['reference'])?.isInvalidated, feature).toBe(true);
  }
});

it('refuses a misspelt feature when the types are checked', () => {
  const client = new QueryClient();
  // @ts-expect-error: not a feature
  invalidate(client, 'transaction');
  // @ts-expect-error: not a feature
  featureQuery({ queryKey: ['tag'], dependsOn: [], queryFn: () => 1 });
  // @ts-expect-error: not a feature
  featureQuery({ queryKey: ['tags'], dependsOn: ['account'], queryFn: () => 1 });
  // @ts-expect-error: not a feature
  client.fetchQuery({ queryKey: ['tags'], queryFn: () => 1, meta: { dependsOn: ['account'] } });
});

it('keeps the type of the answer, also through select', async () => {
  const options = featureQuery({
    queryKey: ['tags', 1],
    dependsOn: [],
    queryFn: async () => ({ name: 'Cottage' }),
    select: ({ name }) => name.length,
  });
  const client = new QueryClient();
  const tag = await client.fetchQuery(
    featureQuery({ ...options, dependsOn: [], select: undefined }),
  );
  expectTypeOf(tag).toEqualTypeOf<{ name: string }>();
  expectTypeOf(client.getQueryData(options.queryKey)).toEqualTypeOf<{ name: string } | undefined>();
  expect(new QueryObserver(client, options).getCurrentResult().data).toBe(7);
});
