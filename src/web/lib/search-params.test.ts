import { createMemoryHistory } from '@tanstack/react-router';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { ownSearch } from '@/web/lib/search-params';
import { createAppRouter } from '@/web/router';

const routerAt = (url: string) => createAppRouter(createMemoryHistory({ initialEntries: [url] }));

describe('search params', () => {
  it.each(['1.50', 'null', 'true', '2026', '"tea"', '[1]', '{"a":1}', 'a & b=c', 'café+'])(
    'keep the text %s',
    async (text) => {
      const router = routerAt(`/spending?${new URLSearchParams({ q: text })}`);
      expect(router.latestLocation.search).toEqual({ q: text });
      await router.navigate({ to: '/accounts', search: { q: text } as never });
      expect(router.latestLocation.pathname).toBe('/accounts');
      expect(router.latestLocation.search).toEqual({ q: text });
      expect(new URLSearchParams(router.history.location.search).get('q')).toBe(text);
    },
  );

  it('write numbers as they are, and leave out what is not set', () => {
    const { href } = routerAt('/').buildLocation({
      to: '/spending',
      search: { page: 2, open: false, q: undefined, sort: null } as never,
    });
    expect(href).toBe('/spending?page=2&open=false');
  });

  it('leave a page without them as it was', () => {
    const router = routerAt('/settings/tags');
    expect(router.latestLocation).toMatchObject({ href: '/settings/tags', search: {} });
    expect(router.buildLocation({ to: '/plan' }).href).toBe('/plan');
  });
});

describe('the search params of a page', () => {
  const searchOf = async (url: string) => {
    const router = routerAt(url);
    await router.load();
    return router.state.matches.at(-1)?.search;
  };

  it('do not hold what the page refuses', async () => {
    const page = '/dev/components';
    expect(await searchOf(`${page}?parts=no&status=pending`)).toEqual({
      parts: 'no',
      status: 'pending',
    });
    expect(await searchOf(`${page}?parts=junk&status=maybe&q=tea`)).toEqual({ q: 'tea' });
  });

  it('are checked against a list or with a function', () => {
    const search = ownSearch({ paid: ['card', 'cash'], page: (text) => /^\d+$/.test(text) });
    expectTypeOf(search({}).paid).toEqualTypeOf<'card' | 'cash' | undefined>();
    expectTypeOf(search({}).page).toEqualTypeOf<string | undefined>();
    expect(search({ paid: 'cash', page: '2', other: 'x' })).toStrictEqual({
      paid: 'cash',
      page: '2',
    });
    expect(search({ paid: 'junk', page: 'x' })).toStrictEqual({ paid: undefined, page: undefined });
  });
});
