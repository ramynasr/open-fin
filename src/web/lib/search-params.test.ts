import { createMemoryHistory } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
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
