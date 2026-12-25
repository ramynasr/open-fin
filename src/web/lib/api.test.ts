import { onlineManager } from '@tanstack/react-query';
import { Hono } from 'hono';
import { hc } from 'hono/client';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { fail, handleError } from '@/server/lib/errors';
import { validate } from '@/server/lib/validate';
import { ApiError, api, createQueryClient, send, sendForFile } from './api';
import { referenceQueryOptions } from './reference';

const answer = (body: string | null, status: number, type: string) => {
  const fetch = vi.fn(
    async (_url: string) => new Response(body, { status, headers: { 'content-type': type } }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const problemOf = (request: Promise<unknown>) =>
  request.then(
    () => null,
    (error: unknown) => error,
  );
const problem = () => problemOf(send(api.health.$get()));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

/** Endpoints that answer in every way the real ones do, with the real error handling. */
const endpoints = new Hono()
  .get('/tag', (c) => c.json({ name: 'Cottage' }))
  .get('/csv', (c) => c.text('date,amount', 200, { 'content-type': 'text/csv' }))
  .post('/import', (c) =>
    c.req.query('again') ? c.json({ added: 0 }, 200) : c.json({ id: 'new' }, 201),
  )
  .get('/maybe', (c) =>
    c.req.query('no')
      ? c.json({ error: { code: 'gone', message: 'No' } }, 404)
      : c.json({ count: 1 }, 200),
  )
  .delete('/tag', (c) => c.body(null, 204))
  .post('/later', (c) => c.body(null, 202))
  .get('/missing', (c) => {
    if (c.req.path) fail(404, 'No such tag');
    return c.json(1);
  })
  .get('/used', (c) => {
    if (c.req.path) fail(409, 'This tag is in use', { code: 'in_use', details: { count: 3 } });
    return c.json(1);
  })
  .get('/crash', (c) => {
    if (c.req.path) throw new Error('A bug');
    return c.json(1);
  })
  .get('/checked', validate('query', z.object({ page: z.coerce.number() })), (c) => c.json(1));
endpoints.onError(handleError);
const client = hc<typeof endpoints>('http://localhost', {
  fetch: (input: string | URL | Request, init?: RequestInit) => endpoints.request(input, init),
});

it('gives what a success holds, with its type', async () => {
  const tag = await send(client.tag.$get());
  expectTypeOf(tag).toEqualTypeOf<{ name: string }>();
  expect(tag).toEqual({ name: 'Cottage' });

  const csv = await send(client.csv.$get());
  expectTypeOf(csv).toEqualTypeOf<'date,amount'>();
  expect(csv).toBe('date,amount');

  const added = await send(client.import.$post());
  expectTypeOf(added).toEqualTypeOf<{ added: number } | { id: string }>();
  expect(added).toEqual({ id: 'new' });

  // The shape of an error is not one of the answers, because it is thrown.
  const maybe = await send(client.maybe.$get());
  expectTypeOf(maybe).toEqualTypeOf<{ count: number }>();

  const nothing = await send(client.tag.$delete());
  expectTypeOf(nothing).toEqualTypeOf<null>();
  expect(nothing).toBeNull();
  expect(await send(client.later.$post())).toBeNull();
});

it('gives each refusal of the server with its own words, with or without details', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const missing = await problemOf(send(client.missing.$get()));
  expect(missing).toBeInstanceOf(ApiError);
  expect(missing).toMatchObject({ status: 404, code: 'not_found', message: 'No such tag' });
  expect(await problemOf(send(client.used.$get()))).toMatchObject({
    status: 409,
    code: 'in_use',
    message: 'This tag is in use',
    details: { count: 3 },
  });
  expect(await problemOf(send(client.crash.$get()))).toMatchObject({
    status: 500,
    code: 'internal',
    message: 'Something went wrong on the server',
  });
  expect(await problemOf(send(client.checked.$get({ query: { page: 'x' } })))).toMatchObject({
    status: 400,
    code: 'validation',
    details: [{ path: ['page'] }],
  });
});

it('gives other failures the same shape', async () => {
  answer('', 502, 'text/plain');
  expect(await problem()).toMatchObject({ code: 'unexpected', status: 502 });
  answer('<html>Bad gateway</html>', 502, 'text/html');
  expect(await problem()).toMatchObject({ code: 'unexpected', status: 502 });
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  expect(await problem()).toMatchObject({ code: 'unreachable', status: 0 });
});

it.each([
  ['a page', '<html>Sign in to the network</html>', 'text/html'],
  ['broken JSON', '{"status":', 'application/json'],
  ['JSON without anything in it', '', 'application/json'],
])('refuses a 200 that is %s', async (_, body, type) => {
  answer(body, 200, type);
  expect(await problem()).toMatchObject({ code: 'unexpected', status: 200 });
});

it('tells an empty text from an answer without a body', async () => {
  answer('', 200, 'text/csv');
  expect(await send(api.health.$get())).toBe('');
  answer(null, 204, 'application/json');
  expect(await send(api.health.$get())).toBeNull();
});

it('repeats a read that may work the next time, and no other', () => {
  const retry = createQueryClient().getDefaultOptions().queries?.retry as (
    count: number,
    error: Error,
  ) => boolean;
  expect(retry(0, new ApiError(0, 'unreachable', ''))).toBe(true);
  expect(retry(0, new ApiError(500, 'internal', ''))).toBe(true);
  expect(retry(3, new ApiError(500, 'internal', ''))).toBe(false);
  expect(retry(0, new ApiError(404, 'not_found', ''))).toBe(false);
});

it('reads and changes while the browser is offline, as the server may be this machine', async () => {
  onlineManager.setOnline(false);
  const queries = createQueryClient();
  expect(await queries.fetchQuery({ queryKey: ['tags'], queryFn: () => 1 })).toBe(1);
  const change = queries.getMutationCache().build(queries, { mutationFn: async () => 2 });
  expect(await change.execute(undefined)).toBe(2);
  expect(queries.getDefaultOptions().queries?.refetchOnReconnect).toBe(true);
});

it('asks for closed and hidden records, which old transactions still name', async () => {
  const lists = { accounts: [], categories: [], tags: [], payees: [] };
  const fetch = answer(JSON.stringify(lists), 200, 'application/json');
  expect(await createQueryClient().fetchQuery(referenceQueryOptions)).toEqual(lists);
  expect(fetch.mock.calls[0]?.[0]).toMatch(/\/api\/reference\?include=hidden$/);
});

it('gives a file as it is, and says what went wrong instead of saving that', async () => {
  const file = await sendForFile(client.csv.$get());
  expect([file.type, await file.text()]).toEqual(['text/csv', 'date,amount']);
  expect(await problemOf(sendForFile(client.missing.$get()))).toMatchObject({
    status: 404,
    message: 'No such tag',
  });
  const nobody = Promise.reject(new TypeError('fetch failed'));
  expect(await problemOf(sendForFile(nobody))).toMatchObject({ code: 'unreachable' });
});
