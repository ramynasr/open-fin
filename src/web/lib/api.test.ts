import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, api, createQueryClient, send } from './api';
import { invalidate } from './invalidation';

const answer = (body: string, status = 200) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  );
const problem = () =>
  send(api.health.$get()).then(
    () => null,
    (error: unknown) => error,
  );

afterEach(() => vi.unstubAllGlobals());

it('gives the answer as it was sent', async () => {
  answer('{"status":"ok"}');
  expect(await send(api.health.$get())).toEqual({ status: 'ok' });
});

it('accepts a success that has nothing to say', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
  expect(await problem()).toBeNull();
});

it('turns a refusal into an error with the words of the server', async () => {
  answer('{"error":{"code":"in_use","message":"This tag is in use","details":{"count":3}}}', 409);
  const error = await problem();
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({
    message: 'This tag is in use',
    code: 'in_use',
    status: 409,
    details: { count: 3 },
  });
});

it('gives other failures the same shape', async () => {
  answer('<html>Bad gateway</html>', 502);
  expect(await problem()).toMatchObject({ code: 'unexpected', status: 502 });
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  expect(await problem()).toMatchObject({ code: 'unreachable', status: 0 });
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

it('marks a changed feature and all that is made from it as out of date', async () => {
  const client = new QueryClient();
  const keys = [['tags', 'list'], ['reference'], ['goals']];
  for (const key of keys) client.setQueryData(key, 1);
  await invalidate(client, 'tags');
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, false]);
});
