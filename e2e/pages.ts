import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import SqliteDatabase from 'better-sqlite3';
import type { FileRouteTypes } from '../src/web/routeTree.gen';
import { quiet } from './quiet';
import { expect } from './test';

type Route = FileRouteTypes['to'];
type RouteWithRecord = Extract<Route, `${string}$${string}`>;

/**
 * Which records of the demo data stand for the parameters of a page, by what they are, with a query
 * for the `id` and the `name` that the page is headed by. A new page with a parameter needs a line
 * here, which the type check asks for.
 */
const records: Record<RouteWithRecord, Record<string, string>> = {
  '/accounts/$accountId': {
    account: `select a.id, a.name from accounts a join transactions t on t.account_id = a.id
      group by 1 order by count(*) desc limit 1`,
  },
  '/trackers/$trackerId': {
    tracker: 'select id, name from trackers order by position limit 1',
  },
  '/recurring/$seriesId': { series: 'select id, name from recurring_series limit 1' },
  '/goals/$goalId': {
    goal: 'select g.id, g.name from goals g join goal_entries e on e.goal_id = g.id limit 1',
  },
  // The demo data has none: see `uploadStatement`.
  '/settings/import/$importId': {
    import: 'select id, file_name as name from import_batches limit 1',
  },
  '/reports/$by/$key': {
    category: `select id, name from categories where name = 'Groceries'`,
    payee: `select p.id, p.name from payees p join transactions t on t.payee_id = p.id
      group by 1 order by count(*) desc limit 1`,
    tag: `select g.id, g.name from tags g join transaction_tags t on t.tag_id = g.id
      group by 1 order by count(*) desc limit 1`,
  },
};

export interface AppPage {
  route: string;
  /** What its parameters stand for, or null without any. */
  record: string | null;
}

/**
 * Every page of the built app, from the router's own tree, so that a new one is looked at without
 * being listed. The build in global-setup.ts writes that tree anew before the specs are read.
 */
export function appPages(): AppPage[] {
  const tree = readFileSync('src/web/routeTree.gen.ts', 'utf8');
  const [, list = ''] = tree.match(/interface FileRoutesByTo \{(.*?)\n\}/s) ?? [];
  const routes = [...list.matchAll(/^ {2}'(.+?)':/gm)].map(([, route = '']) => route);
  if (routes.length === 0) throw new Error('No pages found in src/web/routeTree.gen.ts');
  return routes
    .filter((route) => !route.startsWith('/dev/'))
    .sort()
    .flatMap((route): AppPage[] => {
      if (!route.includes('$')) return [{ route, record: null }];
      const kinds = Object.keys(records[route as RouteWithRecord] ?? { record: '' });
      return kinds.map((record) => ({ route, record }));
    });
}

/** Where a page is, and the name of its record, which is its heading. */
export function addressOf(
  { route, record }: AppPage,
  databasePath: string,
): { path: string; name: string | null } {
  if (record === null) return { path: route, name: null };
  const query = records[route as RouteWithRecord]?.[record];
  if (!query) throw new Error(`Say in e2e/pages.ts which record stands for ${route}`);
  const db = new SqliteDatabase(databasePath, { readonly: true });
  const found = db.prepare(query).get() as { id: string; name: string } | undefined;
  db.close();
  if (!found) throw new Error(`There is no ${record} for ${route}`);
  const path = route.replace('$by', record).replace(/\$\w+/, found.id);
  return { path, name: found.name };
}

/** An import that waits for the owner, because the seed data has none. */
export async function uploadStatement(page: Page, url: string) {
  const { accounts } = await (await page.request.get(`${url}/api/reference`)).json();
  const response = await page.request.post(`${url}/api/imports`, {
    multipart: {
      accountId: accounts[0].id,
      file: {
        name: 'signed.csv',
        mimeType: 'text/csv',
        buffer: readFileSync('fixtures/imports/signed.csv'),
      },
    },
  });
  expect(response.status()).toBe(201);
}

/** Waits for what fades or slides in, which would be measured on its way. */
export const standStill = (page: Page) =>
  page.evaluate(async () => {
    // What has just opened stands where it starts from for a moment, before anything moves.
    const start = performance.now();
    for (;;) {
      const waiting = document.querySelector('[data-starting-style]');
      if (!waiting) break;
      if (performance.now() - start > 5000) {
        const { outerHTML } = waiting.cloneNode() as Element;
        throw new Error(`This has not started to move after 5 seconds: ${outerHTML}`);
      }
      await new Promise(requestAnimationFrame);
    }
    await Promise.allSettled(
      document
        .getAnimations()
        // One that goes round and round, or is held, never ends.
        .filter(
          ({ effect, playState }) =>
            playState === 'running' && effect?.getComputedTiming().endTime !== Infinity,
        )
        .map(({ finished }) => finished),
    );
  });

/** Waits until a page has its heading, has loaded and drawn everything it asks for, and stands still. */
export async function settle(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await quiet(page);
  await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /loading/i })).toHaveCount(0);
  await standStill(page);
}

/** The requests that failed, with their address, which the console leaves out. */
function failedRequests(page: Page): string[] {
  const failed: string[] = [];
  page.on('response', (response) => {
    if (response.status() < 400) return;
    failed.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    // The page itself gave up on this one, for example because it has moved on to another address.
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED')
      failed.push(`${reason} ${request.method()} ${request.url()}`);
  });
  return failed;
}

/** Opens a page and looks at what is the same for all: that it is there, whole, and fits. */
export async function openWhole(page: Page, address: string, name: string | null) {
  const failed = failedRequests(page);
  await page.goto(address);
  await settle(page);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveCount(1);
  await expect(heading).toHaveText(name ?? /\S/);
  await expect(page.getByRole('heading', { name: /not found/i })).toHaveCount(0);
  // The whole page, or a part of it.
  await expect(page.getByText(/could not (load|be (shown|checked|searched))/)).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'sideways scroll').toBe(0);
  expect(failed, 'failed requests').toEqual([]);
}
