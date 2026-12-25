import { test as base, expect } from '@playwright/test';
import { createServer } from 'vite';
import { freePort, startApp } from './server';

interface WorkerFixtures {
  /** The built app, started for this worker alone, with its own copy of the seeded database. */
  app: { url: string; databasePath: string };
  /** The same API behind the Vite development server, for routes left out of the build. */
  devUrl: string;
}

/**
 * Playwright's `test` with a private server per worker, so specs that change data can run in
 * parallel. It also fails when a page logs a console error or throws.
 */
export const test = base.extend<{ consoleErrors: string[] }, WorkerFixtures>({
  app: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured argument
    async ({}, use, { parallelIndex }) => {
      const app = await startApp(`worker-${parallelIndex}`);
      await use(app);
      await app.stop();
    },
    { scope: 'worker' },
  ],

  devUrl: [
    async ({ app }, use, { parallelIndex }) => {
      const port = await freePort();
      const vite = await createServer({
        configFile: 'vite.config.ts',
        cacheDir: `../../node_modules/.vite-e2e/${parallelIndex}`,
        logLevel: 'silent',
        server: { host: '127.0.0.1', port, proxy: { '/api': app.url } },
      });
      await vite.listen();
      await use(`http://127.0.0.1:${port}`);
      await vite.close();
    },
    { scope: 'worker' },
  ],

  baseURL: ({ app }, use) => use(app.url),

  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await use(errors);
      expect(errors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
