import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { freePort, run, stop } from './server';
import { expect, test } from './test';

test('the built app serves its pages and the API from one port', async ({ page, request }) => {
  expect(await (await request.get('/api/health')).json()).toEqual({ status: 'ok' });
  for (const [path, title] of [
    ['/', 'Overview'],
    ['/settings/tags', 'Tags'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  }
});

test('the development server proxies the API and withholds the database', async ({
  page,
  request,
  devUrl,
  app,
}) => {
  await page.goto(`${devUrl}/plan`);
  await expect(page.getByRole('heading', { level: 1, name: 'Plan' })).toBeVisible();
  expect(await (await request.get(`${devUrl}/api/health`)).json()).toEqual({ status: 'ok' });
  const database = await request.get(`${devUrl}/@fs${resolve(app.databasePath)}`);
  expect(database.status()).toBe(403);
});

test('development stops before the web server when the API port is taken', async () => {
  const port = await freePort();
  const other = createServer().listen(port, '127.0.0.1');
  await once(other, 'listening');
  const { child, output } = run('dev', {
    PORT: String(await freePort()),
    API_PORT: String(port),
  });
  try {
    const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(15_000) });
    expect(code).toBe(1);
  } finally {
    await stop(child);
    other.close();
  }
  expect(output()).toContain(`Port ${port} is already in use`);
  expect(output()).not.toContain('VITE');
});
