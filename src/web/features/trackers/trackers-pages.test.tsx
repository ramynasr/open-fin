import { createMemoryHistory } from '@tanstack/react-router';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act as step,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { currentSpan } from '@/shared/comparison';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import { drillQuery, reportLines, reportQuery, sumLines } from '@/shared/reports';
import {
  type Tracker,
  type TrackerSettings,
  trackerFigures,
  trackerItems,
  trackerLines,
} from '@/shared/trackers';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { testId, testReference } from '@/web/lib/testing';
import { learnToday } from '@/web/lib/today';
import { createAppRouter } from '@/web/router';
import { stubServer } from '../accounts/testing';
import { act, choose, press, refusal } from '../records/testing';
import { describeGone, describeTracker, shortList } from './words';

const on = '2026-05-17';
const [food, groceries, car, fuel] = [10, 11, 13, 14].map(testId) as [
  string,
  string,
  string,
  string,
];

let made = 100;
function spent(date: string, amount: number, path: string[], rest: Partial<LedgerLine> = {}) {
  made += 1;
  const line: LedgerLine = {
    ...{ id: testId(made), transactionId: testId(made), parentId: null, accountId: testId(1) },
    ...{ currency: 'CAD', date, amount: -amount, payeeId: testId(40), payeeName: 'Harbour Bakery' },
    ...{ categoryId: path.at(-1) ?? null, rootCategoryId: path[0] ?? null, categoryPath: path },
    ...{ kind: 'expense', countsAs: 'expense', tagIds: [], notes: null, status: 'cleared' },
    ...{ originalDescription: null, reviewed: true, flag: null, recurringOccurrenceId: null },
    ...{ planSection: null, inPlan: true, inReports: true, ...rest },
  };
  return line;
}
const ledger = [
  spent('2025-07-04', 3_000, [car]),
  spent('2026-04-10', 10_000, [food, groceries], { tagIds: [testId(30)] }),
  spent('2026-04-20', 4_000, [car]),
  spent('2026-05-02', 8_000, [food, groceries], { tagIds: [testId(30), testId(31)] }),
  spent('2026-05-03', 1_500, [car, fuel], { payeeName: 'Northside Fuel' }),
  spent('2026-05-05', 2_500, [food, groceries], { currency: 'USD', accountId: testId(3) }),
];

const settingsOf = (rest: Partial<TrackerSettings> = {}): TrackerSettings => ({
  ...{ name: 'Food and car', kind: 'category', itemIds: [groceries, car], accountIds: null },
  ...{ currency: 'CAD', monthlyTarget: 20_000, averageMonths: 3, ...rest },
});
type Stored = Pick<Tracker, 'id' | 'name' | 'problem'> & {
  settings: TrackerSettings | null;
  gone?: Tracker['gone'];
};
const stored = (
  number: number,
  rest: Partial<TrackerSettings> = {},
  problem: Tracker['problem'] = null,
): Stored => {
  const settings = settingsOf(rest);
  return { id: testId(number), name: settings.name, settings, problem };
};

/** Answers as the server does, from the lines above. */
function serve(
  list: Stored[],
  {
    since = '2025-01-01',
    beforeDelete,
    beforeRefusal,
  }: { since?: string; beforeDelete?: Promise<void>; beforeRefusal?: Promise<void> } = {},
) {
  const month = on.slice(0, 7);
  const about = { month, range: currentSpan(month, on), since };
  const read = ({ id, name, settings, problem, gone = { items: 0, accounts: 0 } }: Stored) => {
    const base = { id, name, settings, problem, gone };
    if (!settings || problem) return { tracker: { ...base, figures: null } };
    const own = trackerLines(ledger, settings);
    const { figures, spending } = trackerFigures(own, settings, 80, { on, since });
    const section = spending.current.currencies.find((one) => one.currency === settings.currency);
    return {
      tracker: { ...base, figures },
      running: section?.running ?? null,
      items: trackerItems(own, settings, { categories: testReference.categories, on, since }),
    };
  };
  return stubServer(async ({ method, path, body }) => {
    if (method === 'DELETE') await beforeDelete;
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname === '/api/reference') return testReference;
    if (pathname === '/api/reports/lines') {
      const params = Object.fromEntries(searchParams);
      const { dates, categoryIds, tagIds } = filterQuery.parse(params);
      if (dates?.kind !== 'fixed') throw new Error('Expected fixed dates');
      const [kind, itemIds] = tagIds
        ? ['tag' as const, tagIds]
        : ['category' as const, categoryIds];
      const own = trackerLines(ledger, { kind, itemIds: itemIds ?? [], accountIds: null });
      const config = reportQuery.parse(params);
      const drill = drillQuery.parse(params);
      const items = reportLines(own, config, testReference, drill, dates).reverse();
      const total = { amount: sumLines(items, config, drill.part), count: items.length };
      const range = { from: dates.from, to: dates.to };
      return { items, nextCursor: null, total, kinds: ['expense'], range };
    }
    const [, , , id, move] = pathname.split('/');
    const index = list.findIndex((tracker) => tracker.id === id);
    const found = list[index];
    if (method === 'GET' && !id) {
      return { ...about, trackers: list.map((tracker) => read(tracker).tracker) };
    }
    if (method === 'POST' && !id) {
      const settings = settingsOf(body as TrackerSettings);
      if (list.some(({ name }) => name === settings.name)) {
        return refusal(409, 'name_taken', 'Another tracker has this name');
      }
      list.push({ id: testId(99), name: settings.name, settings, problem: null });
      return Response.json({ id: testId(99) }, { status: 201 });
    }
    if (!found) await beforeRefusal;
    if (!found) return refusal(404, 'not_found', 'No such tracker');
    if (method === 'GET') return { ...about, running: null, items: [], ...read(found) };
    if (move) {
      const { to } = body as { to: 'earlier' | 'later' };
      list.splice(index + (to === 'earlier' ? -1 : 1), 0, ...list.splice(index, 1));
    } else if (method === 'DELETE') list.splice(index, 1);
    else {
      const settings = { ...(found.settings ?? settingsOf()), ...(body as object) };
      list[index] = { id: found.id, name: settings.name, settings, problem: null };
    }
    return null;
  });
}

function open(path = '/trackers', isHidden = false) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return {
    path: () => router.state.location.pathname,
    search: () => router.state.location.search as Record<string, string | undefined>,
    back: () => router.history.back(),
    go: (to: string) => router.history.push(to),
  };
}
const detail = `/trackers/${testId(50)}`;
const card = (name: string) => screen.findByRole('article', { name });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const field = <T extends HTMLElement>(label: string) => screen.getByLabelText<T>(label);
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const changesIn = (sent: ReturnType<typeof serve>) => sent.filter(({ method }) => method !== 'GET');
const chartTable = (label: string) => screen.findByRole('region', { name: `${label}, as a table` });
const dataTable = (label: string) => screen.findByLabelText(label, { selector: 'table' });
const rowsIn = async (found: Promise<HTMLElement>) => {
  const table = await found;
  return [...table.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('th, td')].map((cell) => cell.textContent).filter(Boolean),
  );
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 17, 12) });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(2000);
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows each tracker with this month, its average and where it is heading', async () => {
  serve([
    stored(50),
    stored(51, { name: 'Over', itemIds: [groceries], monthlyTarget: 7_000 }),
    stored(52, { name: 'Heading over', itemIds: [groceries], monthlyTarget: 11_000 }),
    stored(53, {
      name: 'Watched',
      kind: 'tag',
      itemIds: [30, 31].map(testId),
      monthlyTarget: null,
    }),
  ]);
  open();
  const first = await card('Food and car');
  // 80.00 and 15.00 this month. February to April came to 140.00, of which 40.00 after the 17th.
  expect(first.textContent).toContain('Groceries and Car');
  expect(first.textContent).toContain('May 2026 so far$95.00 of $200.00');
  expect(first.textContent).toContain('Average month$46.67Feb 2026 to Apr 2026');
  // 14 days left at 40.00 in the 38 days after the 17th of those months.
  expect(first.textContent).toContain('Month heading for$109.74');
  expect(first.textContent).toContain('On track');
  expect(first.textContent).toContain('Not counted this month, because nothing is converted');
  expect(first.textContent).toContain('US$25.00 in 1 line.');
  expect((await card('Over')).textContent).toContain('($10.00 over) Over target');
  // 14 days left at 0.00 a day after the 17th: nothing more is expected.
  expect((await card('Heading over')).textContent).toContain('$80.00 of $110.00On track');
  // One line has both tags and counts once.
  const watched = await card('Watched');
  expect(watched.textContent).toContain('May 2026 so far$80.00Average month');
  expect(watched.textContent).not.toMatch(/target|On track/);
});

it('says when a month is near its target, and when it is on its way over it', async () => {
  serve([
    // 95.00 so far and heading for 109.74, on average over February to April.
    stored(50, { name: 'Early', monthlyTarget: 10_900 }),
    stored(51, { name: 'Close', itemIds: [groceries], monthlyTarget: 10_000 }),
    stored(52, { name: 'Calm', itemIds: [groceries], monthlyTarget: 10_001 }),
  ]);
  open();
  expect((await card('Early')).textContent).toContain('$95.00 of $109.00Heading over target');
  expect((await card('Close')).textContent).toContain('$80.00 of $100.00Near target');
  expect((await card('Calm')).textContent).toContain('$80.00 of $100.01On track');
});

it('adds a tracker for two categories with a target', async () => {
  const sent = serve([stored(50, { name: 'Taken' })]);
  open();
  await card('Taken');
  press('Add tracker');
  const dialog = await screen.findByRole('dialog', { name: 'Add a tracker' });
  const submit = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add tracker' }));
  submit();
  expect(await screen.findByText('Choose at least one')).toBeTruthy();
  expect(screen.getByText('Enter a name')).toBeTruthy();

  // Income and transfers are not spending.
  fireEvent.click(screen.getByRole('combobox', { name: /^Categories/ }));
  await screen.findByRole('option', { name: /Groceries/ });
  expect(screen.queryByRole('option', { name: /Pay|Transfers/ })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Groceries/ }));
  fireEvent.click(screen.getByRole('option', { name: /^Car/ }));
  fill('Name', 'Taken');
  fill('Monthly target', '0');
  fireEvent.blur(field('Monthly target'));
  submit();
  expect(await screen.findByText('A target is more than zero')).toBeTruthy();
  // Only one press counts in one moment, and nobody is this quick.
  await new Promise((resolve) => setTimeout(resolve, 10));
  fill('Monthly target', '200');
  fireEvent.blur(field('Monthly target'));
  submit();
  expect(await screen.findByText('Another tracker has this name')).toBeTruthy();
  fill('Name', 'TAKEN');
  expect(screen.getByText('Another tracker has this name')).toBeTruthy();
  fill('Name', 'Food and car');
  expect(screen.queryByText('Another tracker has this name')).toBeNull();
  submit();
  expect((await card('Food and car')).textContent).toContain('$95.00 of $200.00');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changesIn(sent).at(-1)?.body).toEqual({ ...settingsOf(), averageMonths: 6 });
});

it('starts the choice again for another kind, and sends only what changed', async () => {
  const sent = serve([stored(50)]);
  open();
  await card('Food and car');
  await act('Food and car', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  fireEvent.click(screen.getByRole('radio', { name: '12 months' }));
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  expect(changesIn(sent)[0]).toMatchObject({ method: 'PATCH', body: { averageMonths: 12 } });
  expect(Object.keys(changesIn(sent)[0]?.body as object)).toEqual(['averageMonths']);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await act('Food and car', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  expect(screen.getByRole<HTMLInputElement>('radio', { name: '12 months' }).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Tags' }));
  press('Save');
  expect(await screen.findByText('Choose at least one')).toBeTruthy();
  await choose(/^Tags/, /Cottage/);
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(2));
  expect(changesIn(sent)[1]?.body).toEqual({ kind: 'tag', itemIds: [testId(30)] });
});

it('says what was deleted, and drops it with the next save', async () => {
  const lost = { itemIds: [groceries, testId(77)], accountIds: [testId(1), testId(78)] };
  const sent = serve([{ ...stored(50, lost), gone: { items: 1, accounts: 1 } }]);
  open();
  const found = await card('Food and car');
  expect(found.textContent).toContain('1 category and 1 account it had were deleted');
  await act('Food and car', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  expect(changesIn(sent)[0]?.body).toEqual({ itemIds: [groceries], accountIds: [testId(1)] });
});

it('asks for what cannot be shown to be chosen again', async () => {
  const sent = serve([
    {
      ...stored(50, { name: 'No accounts', accountIds: [testId(78)] }, 'no_accounts'),
      gone: { items: 0, accounts: 1 },
    },
    stored(51, { name: 'No items', itemIds: [testId(77)] }, 'no_items'),
    { ...stored(52, {}, 'unreadable'), name: 'Broken', settings: null },
  ]);
  open();
  expect((await card('Broken')).textContent).toContain('can no longer be read');
  expect((await card('No items')).textContent).toContain('Everything it tracked was deleted');
  expect((await card('No accounts')).textContent).not.toContain('so far');

  // An empty choice of accounts turns into all of them only when the owner says so.
  await act('No accounts', 'Edit…');
  expect(await screen.findByText(/^The accounts it watched were deleted\. Choose/)).toBeTruthy();
  await choose(/^Accounts/, /Everyday/);
  fireEvent.click(screen.getByRole('option', { name: /Everyday/ }));
  expect(await screen.findByText(/^The accounts it watched were deleted\. Choose/)).toBeTruthy();
  press('Save');
  const accounts = screen.getByRole('combobox', { name: /^Accounts/ });
  await waitFor(() => expect(document.activeElement).toBe(accounts));
  // As with the keyboard, which leaves the focus on a button that then goes away.
  screen.getByRole('button', { name: 'Count all accounts' }).focus();
  press('Count all accounts');
  expect(await screen.findByText('Choose none to count all of them.')).toBeTruthy();
  expect(document.activeElement).toBe(accounts);
  expect(changesIn(sent)).toHaveLength(0);
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  expect(changesIn(sent)[0]?.body).toEqual({ accountIds: null });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await act('Broken', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Broken' });
  expect(field<HTMLInputElement>('Name').value).toBe('Broken');
  await choose(/^Categories/, /^Car/);
  // Nor does it say that it counted every account, which nobody knows.
  expect(screen.getByText(/settings could not be read\. Choose its accounts again/)).toBeTruthy();
  expect(screen.queryByText('All accounts')).toBeNull();
  press('Save');
  await choose(/^Accounts/, /Everyday/);
  expect(screen.queryByText(/settings could not be read/)).toBeNull();
  expect(changesIn(sent)).toHaveLength(1);
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(2));
  const chosen = { name: 'Broken', itemIds: [car], accountIds: [testId(1)] };
  expect(changesIn(sent)[1]?.body).toMatchObject(chosen);
});

it('does not count every account when its items are gone as well', async () => {
  const lost = { itemIds: [testId(77)], accountIds: [testId(78)] };
  const sent = serve([{ ...stored(50, lost, 'no_items'), gone: { items: 1, accounts: 1 } }]);
  open();
  await card('Food and car');
  await act('Food and car', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  await choose(/^Categories/, /^Car/);
  const warning = /^The accounts it watched were deleted\. Choose/;
  expect(screen.getByText(warning)).toBeTruthy();
  press('Save');
  await choose(/^Accounts/, /Everyday/);
  expect(screen.queryByText(warning)).toBeNull();
  expect(changesIn(sent)).toHaveLength(0);
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  expect(changesIn(sent)[0]?.body).toEqual({ itemIds: [car], accountIds: [testId(1)] });
});

it('can rename a tracker of more items than may be chosen', async () => {
  const itemIds = [groceries, ...Array.from({ length: 120 }, (_, index) => testId(1000 + index))];
  const categories = itemIds.map((id, index) => ({
    ...(testReference.categories.find((one) => one.id === groceries) as object),
    ...{ id, name: `Part ${index}` },
  }));
  vi.spyOn(testReference, 'categories', 'get').mockReturnValue(categories as never);
  const sent = serve([stored(50, { itemIds })]);
  open();
  await card('Food and car');
  await act('Food and car', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  fill('Name', 'Parts');
  press('Save');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  expect(changesIn(sent)[0]?.body).toEqual({ name: 'Parts' });
});

it('moves and deletes trackers, and keeps the focus near', async () => {
  const sent = serve([stored(50, { name: 'First' }), stored(51, { name: 'Second' })]);
  open();
  await card('First');
  const names = () => screen.getAllByRole('article').map((one) => one.getAttribute('aria-label'));
  await act('First', 'Move later');
  await waitFor(() => expect(names()).toEqual(['Second', 'First']));
  const menu = () => screen.getByRole('button', { name: 'Actions for First' });
  await waitFor(() => expect(document.activeElement).toBe(menu()));
  expect(changesIn(sent)[0]).toMatchObject({ path: `/api/trackers/${testId(50)}/move` });
  fireEvent.click(menu());
  const last = await screen.findByRole('menuitem', { name: 'Move later' });
  expect(last.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
  await screen.findByRole('alertdialog', { name: 'Delete First?' });
  press('Delete tracker');
  await waitFor(() => expect(names()).toEqual(['Second']));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add tracker' })),
  );
});

it('has the year, the month and its items, and opens the lines of each', async () => {
  serve([stored(50)]);
  const { search } = open(detail);
  await heading('Food and car');
  expect(
    screen.getByText('Spending in CAD on Groceries and Car, sub-categories included.'),
  ).toBeTruthy();
  const months = await rowsIn(chartTable('Spent by month'));
  expect(months).toHaveLength(13);
  expect(months.at(-2)).toEqual(['May 2026', '$95.00']);
  expect(months.at(-1)).toEqual(['Target', '$200.00']);
  expect(await rowsIn(dataTable('What this month is made of'))).toEqual([
    ['Groceries', '$80.00', '$33.33', expect.stringContaining('$46.67')],
    ['Car', '$15.00', '$0.00', expect.stringContaining('$15.00')],
  ]);
  expect(await rowsIn(dataTable('Transactions of this month'))).toHaveLength(2);

  const panel = (name: string) => screen.findByRole('dialog', { name });
  const close = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(search()).toEqual({});
  };
  const year = await chartTable('Spent by month');
  fireEvent.click(within(year).getByRole('button', { name: '$140.00' }));
  await waitFor(async () =>
    expect((await panel('Food and car')).textContent).toContain('Apr 2026$140.002 lines'),
  );
  expect(search()).toEqual({ month: '2026-04' });
  await close();

  const row = (await dataTable('What this month is made of')).querySelector(
    `tr[data-row="${car}"]`,
  ) as HTMLElement;
  fireEvent.click(row);
  await waitFor(async () => expect((await panel('Car')).textContent).toContain('Northside Fuel'));
  expect(search()).toEqual({ item: car });
  await close();
});

it('stays where it is on the page when a figure opens and closes', async () => {
  serve([stored(50)]);
  const { search } = open(detail);
  const year = await chartTable('Spent by month');
  await rowsIn(dataTable('Transactions of this month'));
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  fireEvent.click(within(year).getByRole('button', { name: '$140.00' }));
  await screen.findByRole('dialog', { name: 'Food and car' });
  expect(search()).toEqual({ month: '2026-04' });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(scrollTo).not.toHaveBeenCalled();
});

it('says in which currency nothing is spent', async () => {
  serve([stored(50, { accountIds: [testId(3)] })]);
  open(detail);
  expect(await screen.findByText('Nothing spent on this in CAD so far this month.')).toBeTruthy();
  expect(screen.getByRole('main').textContent).toContain('US$25.00 in 1 line.');
});

it('opens the lines up to a day, and ignores a link to what is not there', async () => {
  serve([stored(50)]);
  open(`${detail}?until=2026-05-02`);
  await waitFor(async () =>
    expect((await screen.findByRole('dialog')).textContent).toContain('$80.00'),
  );
  cleanup();
  for (const old of ['until=2026-05-30', 'month=2020-01', `item=${fuel}`, 'item=x']) {
    open(`${detail}?${old}`);
    await rowsIn(dataTable('Transactions of this month'));
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
  }
});

it('links to the same lines in the register', async () => {
  serve([stored(50, { accountIds: [testId(1)] })]);
  open(detail);
  const link = await screen.findByRole('link', { name: /Open in Transactions/ });
  const params = new URL(link.getAttribute('href') ?? '', 'http://localhost').searchParams;
  expect(params.get('account')).toContain(testId(1));
  expect(params.get('category')).toContain(groceries);
  expect(params.get('category')).toContain(car);
  expect(params.toString()).toContain('2026-05-01');
  expect(params.toString()).toContain('2026-05-17');
});

it('says from when there are records, and what an item is already counted in', async () => {
  serve([stored(50, { itemIds: [food, groceries], averageMonths: 6 })], { since: '2026-04-10' });
  open(detail);
  await heading('Food and car');
  expect(screen.getByText(/^Records begin on/).textContent).toContain('10');
  // No month before this one is covered from its first day.
  expect(screen.getByText('Not yet')).toBeTruthy();
  expect(screen.getByText('At the pace of this month so far')).toBeTruthy();
  const months = await rowsIn(chartTable('Spent by month'));
  expect(months[0]).not.toContain('$0.00');
  expect((await rowsIn(dataTable('What this month is made of')))[1]?.[0]).toBe(
    'GroceriesAlready counted in Food',
  );
});

it('goes back to the list after its tracker is deleted', async () => {
  serve([stored(50), stored(51, { name: 'Other' })]);
  const { path } = open(detail);
  await heading('Food and car');
  press('Delete');
  await screen.findByRole('alertdialog', { name: 'Delete Food and car?' });
  press('Delete tracker');
  await card('Other');
  expect(path()).toBe('/trackers');
  expect(screen.queryByRole('article', { name: 'Food and car' })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
});

it('is gone when the owner goes back to it after it was deleted', async () => {
  const slow = Promise.withResolvers<void>();
  serve([stored(50), stored(51, { name: 'Other' })], { beforeRefusal: slow.promise });
  const { path, back } = open(detail);
  await heading('Food and car');
  press('Delete');
  await screen.findByRole('alertdialog', { name: 'Delete Food and car?' });
  press('Delete tracker');
  await card('Other');
  back();
  // Nor is it there for a moment, until the server has answered.
  expect(await screen.findByText('Loading the tracker')).toBeTruthy();
  slow.resolve();
  expect(await screen.findByText('No such tracker')).toBeTruthy();
  expect(path()).toBe(detail);
  expect(screen.queryByRole('heading', { name: 'Food and car' })).toBeNull();
});

it('is gone as soon as the server says so, whatever was shown before', async () => {
  const list = [stored(50), stored(51, { name: 'Other' })];
  serve(list);
  const { go } = open(detail);
  await heading('Food and car');
  go('/trackers');
  await card('Food and car');
  // Deleted elsewhere, while its page is still in the cache.
  list.shift();
  go(detail);
  expect(await screen.findByText('No such tracker')).toBeTruthy();
});

it('leaves the owner where they went while it was being deleted', async () => {
  const slow = Promise.withResolvers<void>();
  const sent = serve([stored(50), stored(51, { name: 'Other' })], { beforeDelete: slow.promise });
  const { path, go } = open(detail);
  await heading('Food and car');
  press('Delete');
  await screen.findByRole('alertdialog', { name: 'Delete Food and car?' });
  press('Delete tracker');
  await waitFor(() => expect(changesIn(sent)).toHaveLength(1));
  const other = `/trackers/${testId(51)}`;
  go(other);
  await heading('Other');
  slow.resolve();
  expect(await screen.findByText('Food and car is deleted')).toBeTruthy();
  // Long enough for a page to change.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(path()).toBe(other);
});

it('says when the names could not load, and asks again for what failed', async () => {
  const sent = serve([stored(50)]);
  const plain = globalThis.fetch;
  let isDown = true;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
    isDown && input.startsWith('/api/reference')
      ? refusal(400, 'down', 'The names could not be read')
      : plain(input, init),
  );
  open(detail);
  expect((await screen.findByRole('alert')).textContent).toContain('The tracker could not load');
  const asked = () => sent.filter(({ path }) => path === `/api${detail}`).length;
  expect(asked()).toBe(1);
  isDown = false;
  press('Try again');
  await heading('Food and car');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(asked(), 'the tracker had not failed').toBe(1);
});

it('keeps what was typed in its form when another day begins', async () => {
  learnToday(on);
  onTestFinished(() => learnToday(null));
  const sent = serve([stored(50)]);
  open(detail);
  await heading('Food and car');
  press('Edit');
  await screen.findByRole('dialog', { name: 'Edit Food and car' });
  fill('Name', 'Food, car and more');
  const plain = globalThis.fetch;
  const slow = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.startsWith(`/api${detail}`)) await slow.promise;
    return plain(input, init);
  });
  const typed = field<HTMLInputElement>('Name');
  const asked = () => sent.filter(({ path }) => path === `/api${detail}`).length;
  step(() => learnToday('2026-05-18'));
  expect(typed.isConnected).toBe(true);
  const figures = () => screen.getByText('What it is made of').closest('[aria-busy]');
  expect(figures()?.getAttribute('aria-busy'), 'those of the day before').toBe('true');
  slow.resolve();
  await waitFor(() => expect(asked()).toBe(2));
  await waitFor(() => expect(figures()?.getAttribute('aria-busy')).toBe('false'));
  expect(field('Name')).toBe(typed);
  expect(typed.value).toBe('Food, car and more');
});

it('says so when there is no such tracker, or none at all', async () => {
  serve([]);
  open(detail);
  expect(await screen.findByText('No such tracker')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'See your trackers' }));
  expect(await screen.findByText('No trackers yet')).toBeTruthy();
});

it('hides every amount when amounts are hidden', async () => {
  serve([stored(50)]);
  open('/trackers', true);
  expect((await card('Food and car')).textContent).not.toMatch(/\$\d/);
  cleanup();
  open(detail, true);
  await rowsIn(dataTable('Transactions of this month'));
  expect(screen.getByRole('main').textContent).not.toMatch(/\$\d/);
});

it('shortens long lists of names, and counts what is gone', () => {
  expect(shortList(['a', 'b', 'c'])).toBe('a, b and c');
  expect(shortList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b and 3 more');
  const settings = settingsOf({ kind: 'payee', itemIds: [testId(41)], accountIds: [testId(1)] });
  expect(describeTracker(settings, testReference)).toBe(
    'Spending in CAD on Northside Fuel, from Everyday.',
  );
  const tracker = { settings, problem: null, gone: { items: 2, accounts: 0 } } as Tracker;
  expect(describeGone(tracker)).toContain('2 payees it had were deleted');
  expect(describeGone({ ...tracker, gone: { items: 0, accounts: 1 } })).toContain(
    '1 account it had was deleted',
  );
});
