import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '@/db/client';
import { seed } from '@/db/seed';
import { testApp } from '@/server/lib/testing';
import { addPeriods, periodOf, today } from '@/shared/dates';
import { openPage, refusal } from './records/testing';

// In a test of the web app, the address of a module is no file. The server only looks for its migrations by it.
vi.mock('node:url', async (original) => ({
  ...(await original<typeof import('node:url')>()),
  fileURLToPath: () => join(process.cwd(), 'drizzle'),
}));

// The pages on the real server and the demo data, as only that has figures for all of them.
let folder: string;
let db: Database;
let app: ReturnType<typeof testApp>['app'];
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'open-fin-notice-'));
  const path = join(folder, 'demo.db');
  seed(path);
  db = openDatabase(path);
  app = testApp({ db }).app;
  // The demo data has an empty bin.
  const deleted = 'update transactions set deleted_at = ? where id = ?';
  db.$client.prepare(deleted).run(new Date().toISOString(), idOf('transactions'));
}, 60_000);
afterAll(() => {
  closeDatabase(db);
  rmSync(folder, { recursive: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const idOf = (table: string, rest = '') =>
  (db.$client.prepare(`select id from ${table} ${rest} limit 1`).get() as { id: string }).id;

const oldFigures = 'These figures could not be refreshed, so they may be out of date.';
const again = () => screen.queryByRole('button', { name: 'Try again' });

/** Opens a page, once everything on it has loaded, or failed: requests to `failing` do. */
async function open(page: string, failing: string | null = null) {
  const asked: string[] = [];
  /** Requests to this path are answered only once `release` is called. */
  let held: string | null = null;
  let release = () => {};
  let isFree = Promise.resolve();
  let open = 0;
  const answer = async (path: string) => {
    open += 1;
    const response = await app.request(path);
    open -= 1;
    // Without what the server tells of changes: then a return to the page asks for everything again.
    return new Response(await response.text(), { status: response.status, headers: jsonHeaders });
  };
  const history = createMemoryHistory({ initialEntries: [page] });
  openPage(
    page,
    async ({ path, query }) => {
      asked.push(path);
      if (isFor(path, failing)) return refusal(400, 'down', 'Down');
      if (isFor(path, held)) await isFree;
      return answer(query.size > 0 ? `${path}?${query}` : path);
    },
    history,
    { reference: () => answer('/api/reference?include=hidden') },
  );
  await waitFor(() => {
    expect(asked.length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/^Loading/)).toEqual([]);
    expect(open).toBe(0);
  });
  return {
    asked,
    fail: (path: string | null) => {
      failing = path;
    },
    hold: (path: string) => {
      held = path;
      isFree = new Promise((resolve) => {
        release = resolve;
      });
    },
    release: () => release(),
    /** Goes to the same page with other settings. */
    go: (to: string) => act(() => history.push(to)),
  };
}
const isFor = (path: string, some: string | null) =>
  some !== null && new RegExp(`^${some}$`).test(path);
const lastMonth = addPeriods(periodOf(today(), 'month'), -1);
const jsonHeaders = { 'content-type': 'application/json' };

/** What is on the page, without the notice. */
function shown() {
  const page = screen.getByRole('main').cloneNode(true) as HTMLElement;
  for (const live of page.querySelectorAll('p[aria-live=polite]')) live.parentElement?.remove();
  return page.textContent;
}

const uuid = '[0-9a-f-]{36}';
const pages: { page: string; id?: () => string; fails: string }[] = [
  // One of its cards, and one of another feature.
  { page: '/', fails: '/api/net-worth' },
  { page: '/', fails: '/api/recurring/upcoming' },
  { page: '/transactions', fails: '/api/transactions' },
  { page: '/transactions', fails: '/api/transactions/totals' },
  { page: '/transactions/deleted', fails: '/api/transactions/deleted' },
  { page: '/transactions/transfers', fails: '/api/transfers/suggestions' },
  { page: '/accounts', fails: '/api/accounts' },
  { page: '/accounts/$id', id: () => idOf('accounts'), fails: `/api/accounts/${uuid}` },
  { page: '/accounts/$id', id: () => idOf('accounts'), fails: '/api/transactions' },
  { page: '/spending', fails: '/api/spending' },
  { page: '/spending?view=list', fails: '/api/reports/lines' },
  { page: '/plan', fails: '/api/plan' },
  { page: '/calendar', fails: '/api/calendar/projection' },
  { page: '/calendar?view=month', fails: '/api/calendar/month' },
  { page: '/calendar/refunds', fails: '/api/refunds' },
  { page: '/recurring', fails: '/api/recurring' },
  { page: '/recurring', fails: '/api/recurring/occurrences' },
  { page: '/recurring?view=found', fails: '/api/recurring/detected' },
  {
    page: '/recurring/$id',
    id: () => idOf('recurring_series'),
    fails: '/api/recurring/occurrences',
  },
  { page: '/trackers', fails: '/api/trackers' },
  { page: '/trackers/$id', id: () => idOf('trackers'), fails: `/api/trackers/${uuid}` },
  { page: '/trackers/$id', id: () => idOf('trackers'), fails: '/api/reports/lines' },
  { page: '/goals', fails: '/api/goals' },
  { page: '/goals/$id', id: () => idOf('goals'), fails: `/api/goals/${uuid}` },
  { page: '/reports', fails: '/api/reports' },
  { page: '/reports/summary', fails: '/api/reports/summary' },
  {
    page: '/reports/category/$id',
    id: () => idOf('categories', "where name = 'Groceries'"),
    fails: '/api/reports/detail',
  },
  { page: '/reports/print', fails: '/api/reports' },
  { page: '/net-worth', fails: '/api/net-worth' },
];

it.each(pages)('keeps the figures of $page and says so while $fails fails', async (each) => {
  const page = each.page.replace('$id', each.id?.() ?? '');
  const { asked, fail } = await open(page);
  const before = shown();
  expect(before).toMatch(/\d\.\d\d/);
  expect(screen.queryByText(oldFigures)).toBeNull();

  fail(each.fails);
  fireEvent(window, new Event('visibilitychange'));
  await screen.findByText(oldFigures);
  expect(screen.queryAllByRole('alert'), 'it is no first load').toEqual([]);
  expect(shown()).toBe(before);

  fail(null);
  await waitFor(() => expect(again()).toBeTruthy());
  asked.length = 0;
  fireEvent.click(again() as HTMLElement);
  await waitFor(() => expect(screen.queryByText(oldFigures)).toBeNull());
  expect(asked.length, 'it asked for what had failed, and for nothing else').toBeGreaterThan(0);
  expect(asked.filter((path) => !isFor(path, each.fails))).toEqual([]);
  expect(shown()).toBe(before);
});

it('says it once when nothing on the page could be refreshed', async () => {
  const { fail } = await open('/');
  fail('/api/.*');
  fireEvent(window, new Event('visibilitychange'));
  expect(await screen.findAllByText(oldFigures)).toHaveLength(1);
});

it.each([
  { page: '/spending?currency=CAD', fails: '/api/reports/lines' },
  { page: '/plan?open=income', fails: '/api/plan/lines' },
])('says in the panel of $page what could not be refreshed there', async ({ page, fails }) => {
  const { fail } = await open(page);
  const panel = await screen.findByRole('dialog');
  await within(panel).findByRole('grid');
  fail(fails);
  fireEvent(window, new Event('visibilitychange'));
  await within(panel).findByText(oldFigures);
  expect(screen.getAllByText(oldFigures), 'not on the page behind it').toHaveLength(1);
  fail(null);
  await waitFor(() => expect(again()).toBeTruthy());
  const button = again() as HTMLElement;
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByText(oldFigures)).toBeNull());
  // It is moved just after the notice has gone.
  await waitFor(() =>
    expect(panel.contains(document.activeElement), 'the focus stays in the panel').toBe(true),
  );
});

it.each([
  { page: '/transactions', fails: '/api/transactions', title: 'The transactions could not load' },
  { page: '/accounts', fails: '/api/accounts', title: 'Your accounts could not load' },
  { page: '/spending', fails: '/api/spending', title: 'Spending could not load' },
  { page: '/plan', fails: '/api/plan', title: 'The plan could not load' },
  {
    ...{ page: '/calendar', fails: '/api/calendar/projection' },
    title: 'The calendar could not load',
  },
  { page: '/recurring', fails: '/api/recurring', title: 'What repeats could not load' },
  { page: '/trackers', fails: '/api/trackers', title: 'Your trackers could not load' },
  { page: '/goals', fails: '/api/goals', title: 'Your goals could not load' },
  { page: '/reports', fails: '/api/reports', title: 'The report could not load' },
  { page: '/net-worth', fails: '/api/net-worth', title: 'Your net worth could not load' },
])('says "$title" on $page, why, and tries again', async ({ page, fails, title }) => {
  const { fail } = await open(page, fails);
  const alert = screen.getByRole('alert');
  expect(within(alert).getByRole('heading').textContent).toBe(title);
  expect(alert.textContent).toContain('Down');
  expect(screen.queryByText(oldFigures)).toBeNull();
  fail(null);
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(title)).toBeNull());
  await waitFor(() => expect(shown()).toMatch(/\d\.\d\d/));
});

it.each([
  { page: '/transactions', to: '/transactions?sort=amount', waits: '/api/transactions' },
  { page: '/spending', to: '/spending?by=payee', waits: '/api/spending' },
  { page: '/plan', to: `/plan?month=${lastMonth}`, waits: '/api/plan' },
  { page: '/calendar', to: '/calendar?span=6m', waits: '/api/calendar/projection' },
  {
    ...{ page: '/calendar?view=month', to: `/calendar?view=month&month=${lastMonth}` },
    waits: '/api/calendar/month',
  },
  { page: '/recurring', to: '/recurring?days=60', waits: '/api/recurring/occurrences' },
  { page: '/reports', to: '/reports?by=payee', waits: '/api/reports' },
  { page: '/reports/summary', to: '/reports/summary?per=year', waits: '/api/reports/summary' },
  { page: '/net-worth', to: '/net-worth?range=1m', waits: '/api/net-worth' },
])('takes the figures of before out of use on $page until $to is here', async (each) => {
  const { hold, release, go } = await open(each.page);
  const main = screen.getByRole('main');
  const inert = () => main.querySelectorAll('[aria-busy=true] [inert], [aria-busy=true][inert]');
  expect(inert()).toHaveLength(0);
  hold(each.waits);
  go(each.to);
  await waitFor(() => expect(inert().length).toBeGreaterThan(0));
  for (const part of inert()) {
    if (part.matches('th')) continue;
    expect(part.className).toContain('opacity-60');
    expect(part.textContent).toMatch(/\d\.\d\d/);
  }
  // Another choice can be made meanwhile.
  const isFree = (control: Element) => !control.closest('[inert]');
  expect([...main.querySelectorAll('button, a, input')].some(isFree)).toBe(true);
  expect(screen.queryByText(oldFigures)).toBeNull();
  release();
  await waitFor(() => expect(inert()).toHaveLength(0));
});

it('takes only the chart of an account out of use until that of another period is here', async () => {
  const page = `/accounts/${idOf('accounts')}`;
  const { hold, release, go } = await open(page);
  hold(`/api/accounts/${uuid}`);
  go(`${page}?range=last-1-year`);
  const balance = screen.getByRole('region', { name: 'Balance' });
  const inert = () => screen.getByRole('main').querySelectorAll('[inert]');
  await waitFor(() => expect(inert()).toHaveLength(1));
  const [chart] = inert();
  expect(balance.contains(chart as Node)).toBe(true);
  expect(chart?.className).toContain('opacity-60');
  expect(chart?.textContent, 'what the account holds is of no period').not.toMatch(/Balance today/);
  release();
  await waitFor(() => expect(inert()).toHaveLength(0));
});

it('says that a balance is old after a look at a period that could not load', async () => {
  const page = `/accounts/${idOf('accounts')}`;
  const { asked, fail, go } = await open(page);
  fail(`/api/accounts/${uuid}`);
  fireEvent(window, new Event('visibilitychange'));
  const notice = await screen.findByText(oldFigures);
  go(`${page}?range=last-1-year`);
  await screen.findByText('This period could not load');
  expect(screen.getByText(oldFigures)).toBeTruthy();
  fail(null);
  asked.length = 0;
  const box = within(notice.parentElement as HTMLElement);
  fireEvent.click(box.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(oldFigures)).toBeNull());
  await waitFor(() => expect(screen.queryByText('This period could not load')).toBeNull());
  expect(asked.filter((path) => !isFor(path, `/api/accounts/${uuid}`))).toEqual([]);
});

it('tries a period that could not load again along with the rows that could not be refreshed', async () => {
  const page = `/accounts/${idOf('accounts')}`;
  const { asked, fail, go } = await open(page);
  fail('/api/(accounts|transactions).*');
  go(`${page}?range=last-1-year`);
  await screen.findByText('This period could not load');
  expect(screen.queryByText(oldFigures), 'nothing was refreshed yet').toBeNull();
  fireEvent(window, new Event('visibilitychange'));
  const notice = await screen.findByText(oldFigures);
  fail(null);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(2));
  asked.length = 0;
  const box = within(notice.parentElement as HTMLElement);
  fireEvent.click(box.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(oldFigures)).toBeNull());
  await waitFor(() => expect(screen.queryByText('This period could not load')).toBeNull());
  expect([...asked].sort()).toEqual([
    `/api${page}`,
    '/api/transactions',
    '/api/transactions/totals',
  ]);
});

it('says that a month is old once one of its days is open too', async () => {
  const { fail, hold, release } = await open('/calendar?view=month');
  fail('/api/calendar/month');
  fireEvent(window, new Event('visibilitychange'));
  await screen.findByText(oldFigures);
  fail(null);
  hold('/api/calendar/month');
  fireEvent.click(document.querySelector('[data-date]') as HTMLElement);
  await screen.findByRole('dialog');
  expect(screen.getByText(oldFigures)).toBeTruthy();
  release();
  await waitFor(() => expect(screen.queryByText(oldFigures)).toBeNull());
});
