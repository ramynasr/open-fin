import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { newId } from '../src/shared/ids';
import { settle } from './pages';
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

// Anything the policy refuses is a console error as well, which fails every test (see e2e/test.ts).
test('the page runs its own scripts under a policy, and in no frame', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const answer = await page.goto('/');
  const policy = await answer?.headerValue('content-security-policy');
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toContain('unsafe-eval');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  await expect(page.locator('html'), 'the script within the page ran').toHaveClass(/dark/);
});

test('the files of the app come compressed, and only once', async ({ page }) => {
  const sizes = () =>
    page.evaluate(() =>
      (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter(({ name }) => /\/assets\/.*\.(js|css)$/.test(name))
        .map(({ transferSize, encodedBodySize, decodedBodySize }) => ({
          ...{ transferSize, encodedBodySize, decodedBodySize },
        })),
    );
  await page.goto('/');
  await settle(page);
  const total = (all: Awaited<ReturnType<typeof sizes>>, key: keyof (typeof all)[number]) =>
    all.reduce((sum, one) => sum + one[key], 0);
  const first = await sizes();
  expect(total(first, 'encodedBodySize')).toBeLessThan(total(first, 'decodedBodySize') / 2);
  await page.goto('/transactions');
  await settle(page);
  // The code of this page alone is new.
  expect(total(await sizes(), 'transferSize')).toBeLessThan(total(first, 'transferSize') / 4);
});

test('a filter with far too many records gets an answer that says so', async ({ request }) => {
  for (const count of [400, 800]) {
    const tags = Array.from({ length: count }, newId).join('.');
    const response = await request.get(`/api/transactions?tag=${tags}`);
    expect(response.status()).toBe(400);
  }
});

test('a fresh app shares neither server nor database with the worker', async ({
  page,
  app,
  freshApp,
}) => {
  expect(freshApp.url).not.toBe(app.url);
  expect(freshApp.databasePath).not.toBe(app.databasePath);
  await page.goto(freshApp.url);
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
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
  // Browsers send Origin but no Sec-Fetch-Site from a plain-HTTP address on the local network.
  const change = await request.delete(`${devUrl}/api/nope`, { headers: { origin: devUrl } });
  expect(change.status(), 'reaches the API instead of being refused').toBe(404);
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
