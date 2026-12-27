import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { createServer } from 'vite';
import { moveClock, shiftVariable } from './clock';
import { watchRequests } from './quiet';
import { onFreePort, startApp, viteCacheFolder } from './server';

interface App {
  url: string;
  databasePath: string;
}

interface TestFixtures {
  /**
   * An app and database for one test alone, opened with `page.goto(freshApp.url)`. For tests that
   * change seeded records, app-wide settings or the whole database.
   */
  freshApp: App;
  consoleErrors: string[];
}

interface WorkerFixtures {
  /** The built app, started for this worker alone, with its own copy of the seeded database. */
  app: App;
  /** The same API behind the Vite development server, for routes left out of the build. */
  devUrl: string;
  /** Lets `settle` and `quiet` know what the pages of the browser are waiting for. */
  watchedBrowser: undefined;
}

/** For a server to start or stop. Longer than the limits in server.ts, which say what went wrong. */
const timeout = 90_000;

/** Serves the pages through Vite on this port, with the API of a running app behind them. */
export async function startVite(port: number, api: string, cacheDir: string) {
  const vite = await createServer({
    configFile: 'vite.config.ts',
    cacheDir,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port, proxy: { '/api': { target: api } } },
  });
  try {
    await vite.listen();
  } catch (error) {
    await vite.close();
    throw error;
  }
  return { url: `http://127.0.0.1:${port}`, stop: () => vite.close() };
}

/**
 * Playwright's `test` with a private server per worker, so specs that change data can run in
 * parallel. It also fails when a page logs a console error or throws.
 */
export const test = base.extend<TestFixtures, WorkerFixtures>({
  app: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured argument
    async ({}, use) => {
      const app = await startApp();
      await use(app);
      await app.stop();
    },
    { scope: 'worker', timeout },
  ],

  devUrl: [
    async ({ app }, use, { parallelIndex }) => {
      const cache = join(viteCacheFolder(), String(parallelIndex));
      const vite = await onFreePort((port) => startVite(port, app.url, cache));
      await use(vite.url);
      await vite.stop();
    },
    { scope: 'worker', timeout },
  ],

  watchedBrowser: [
    async ({ browser }, use) => {
      watchRequests(browser);
      await use(undefined);
    },
    { scope: 'worker', auto: true },
  ],

  baseURL: ({ app }, use) => use(app.url),

  context: async ({ context }, use) => {
    const shift = Number(process.env[shiftVariable] ?? 0);
    if (shift) await context.addInitScript(moveClock, shift);
    await use(context);
  },

  freshApp: [
    async ({ page }, use) => {
      const app = await startApp();
      await use(app);
      // A page that is still loading something would log that the app is gone.
      await page.close();
      await app.stop();
    },
    { timeout },
  ],

  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      // Also in another tab that a test opens. A script that copes with a refusal says nothing of it.
      page.context().on('console', (message) => {
        const isRefusal = message.text().startsWith('The policy refused');
        if (isRefusal && message.page() !== page) errors.push(message.text());
      });
      await page.context().addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (refused) => {
          const { effectiveDirective, blockedURI, sourceFile } = refused;
          console.error(`The policy refused ${effectiveDirective} ${blockedURI} of ${sourceFile}`);
        });
      });
      await use(errors);
      expect(errors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
});

// Filter at collection time, before a page, dev server or fresh database is requested.
export const desktopOnly = { tag: '@desktop-only' } as const;
export const phoneOnly = { tag: '@phone-only' } as const;

export { expect };
