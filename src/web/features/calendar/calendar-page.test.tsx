import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type ExpectedEvent, type Projection, projectionQuery, spanRange } from '@/shared/calendar';
import { type ProjectionAccount, project } from '@/shared/projection';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { openPage, press, refusal } from '@/web/features/records/testing';
import { testRow } from '@/web/features/transactions/testing';
import { testId } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const on = '2026-05-17';
const everyday = { id: testId(1), currency: 'CAD', balance: 100000, floor: 0 } as const;
const card = { id: testId(3), currency: 'USD', balance: -20000, floor: -50000 } as const;

const due = (id: number, date: string, amount: number, rest: object = {}) =>
  ({
    ...{ source: 'occurrence', id: testId(id), occurrenceId: testId(id), seriesId: testId(id) },
    ...{ name: `Bill ${id}`, kind: 'bill', isEstimate: false, otherAccountId: null },
    ...{ accountId: everyday.id, date, amount },
    ...rest,
  }) as ExpectedEvent;
const entered = (id: number, date: string, amount: number): ExpectedEvent => ({
  ...{ source: 'transaction', id: testId(id), transactionId: testId(id), name: 'Harbour Bakery' },
  ...{ accountId: everyday.id, date, amount },
});
const base = [
  due(200, '2026-05-10', -5000, { name: 'Phone' }),
  due(201, '2026-06-01', -120000, { name: 'Rent' }),
  due(202, '2026-06-01', 3000, { name: 'Refund club', isEstimate: true, kind: 'income' }),
  entered(203, '2026-06-05', 90000),
  due(204, '2026-07-01', -40000, { name: 'Later rent' }),
];

interface Served {
  events?: ExpectedEvent[];
  accounts?: ProjectionAccount[];
  horizon?: string;
}

/** Answers as the server does, from these events. */
function serve(path: string, { events = base, accounts = [everyday], horizon }: Served = {}) {
  const asked: string[] = [];
  const state: { refusal: Response | null } = { refusal: null };
  openPage(path, ({ path }) => {
    if (path === `/api/transactions/${testId(203)}`) return testRow(203, { notes: 'Ahead' });
    throw new Error(`Not expected: ${path}`);
  });
  const others = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname !== '/api/calendar/projection') return others(input, init);
    asked.push(url.search);
    if (state.refusal) return state.refusal;
    const { span, overdue } = projectionQuery.parse(Object.fromEntries(url.searchParams));
    const range = spanRange(span, on);
    const counted = events.filter(({ date }) => overdue !== 'out' || date >= on);
    return Response.json({
      ...{ today: on, range, horizon: horizon ?? '2027-06-30' },
      overdue: events.filter(({ date }) => date < on).length,
      currencies: project(range, accounts, counted),
    } satisfies Projection);
  });
  return { asked, state };
}

const region = (name = 'Canadian dollars') => screen.findByRole('region', { name });
const rows = async () => {
  const table = within(await region()).getByRole('grid', { name: /known to come/ });
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);
};
/** The days that can be pressed in the table behind the chart. */
const chartDays = async () => {
  const chart = within(await region()).getByRole('figure', { name: /^Projected balance/ });
  return within(chart).getAllByRole('button');
};

async function lookAhead(name: string) {
  fireEvent.click(await screen.findByRole('combobox', { name: 'How far ahead' }));
  const item = await screen.findByRole('option', { name });
  // The list ignores a click that did not begin on it.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows the lowest point, what runs short, and each event with what it leaves', async () => {
  serve('/calendar');
  const section = await region();
  expect(section.textContent).toMatch(/Balance now\$1,000\.00/);
  expect(section.textContent).toMatch(/Lowest point, Jun 1, 2026.{0,3}\$220\.00/);
  expect(section.textContent).toMatch(/Expected on Jun 16, 2026\$680\.00/);
  const short = within(section).getByRole('list', { name: 'Accounts that run short' });
  expect(short.textContent).toMatch(/Everyday goes below zero on Jun 1, 2026/);
  const shown = await rows();
  expect(shown).toHaveLength(4);
  expect(shown[0]).toMatch(/May 17, 2026PhoneOverdueBill.*\$950\.00$/);
  expect(shown[2]).toMatch(/Refund clubEstimateIncome/);
  expect(shown[3]).toMatch(/Harbour BakeryEntered ahead.*\$680\.00$/);
});

it('says that an account ends today below zero, and names a debt as one', async () => {
  const over = { ...card, balance: -60000 };
  serve('/calendar', { accounts: [{ ...everyday, balance: -100 }, over], events: [] });
  expect((await region()).textContent).toMatch(/Everyday ends today below zero/);
  const debt = await region('US dollars');
  expect(debt.textContent).toMatch(/Travel card ends today past its credit limit/);
  expect(debt.textContent).toMatch(/Most owed, May 17, 2026/);
  expect((await region()).textContent).toMatch(/Lowest point/);
  expect(screen.getByRole('heading', { name: 'US dollars' })).toBeTruthy();
  expect(screen.getAllByText('Nothing is known to come')).toHaveLength(2);
});

it('changes the figures, the chart and the list with the range', async () => {
  const { asked } = serve('/calendar');
  expect(await rows()).toHaveLength(4);
  expect(await chartDays()).toHaveLength(3);
  await lookAhead('Next 2 months');
  await waitFor(async () => expect(await rows()).toHaveLength(5));
  expect(await chartDays()).toHaveLength(4);
  expect((await region()).textContent).toMatch(/Expected on Jul 16, 2026\$280\.00/);
  expect(asked).toEqual(['?span=1m', '?span=2m']);
});

it('leaves out what is overdue, and still says how many there are', async () => {
  serve('/calendar');
  expect((await rows())[0]).toMatch(/Phone/);
  const toggle = screen.getByRole('switch', { name: 'Leave out overdue (1)' });
  fireEvent.click(toggle);
  await waitFor(async () => expect(await rows()).toHaveLength(3));
  expect(screen.getByRole('switch', { name: 'Leave out overdue (1)' })).toBeTruthy();
});

it('opens a day from the chart, with each of its events', async () => {
  serve('/calendar');
  const [, rentDay] = await chartDays();
  fireEvent.click(rentDay as HTMLElement);
  const panel = await screen.findByRole('dialog', { name: 'Jun 1, 2026' });
  expect(panel.textContent).toMatch(/-?.?\$220\.00 at the end of the day/);
  const items = within(panel).getAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Rent.*Bill · Everyday/),
    expect.stringMatching(/^Refund club.*Income · Everyday.*Estimate/),
  ]);
  expect(within(panel).queryByRole('link')).toBeNull();
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('has what is overdue among the events of today', async () => {
  serve(`/calendar?day=${on}&currency=CAD`);
  const panel = await screen.findByRole('dialog', { name: 'May 17, 2026' });
  expect(within(panel).getByRole('listitem').textContent).toMatch(
    /^Phone.*Overdue since May 10, 2026$/,
  );
});

it('leads from an entered transaction to it, and to exactly those of its day', async () => {
  serve(`/calendar?day=2026-06-05&currency=CAD`);
  const panel = await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
  const link = within(panel).getByRole('link', { name: /Open in Transactions/ });
  const params = new URL((link as HTMLAnchorElement).href).searchParams;
  expect(Object.fromEntries(params)).toEqual({
    account: testId(1),
    date: '2026-06-05..2026-06-05',
  });
  press('Open transaction');
  const editor = await screen.findByRole('dialog', { name: 'Edit transaction' });
  expect(within(editor).getByLabelText<HTMLInputElement>('Notes').value).toBe('Ahead');
});

it('says from which day on repeating items are missing', async () => {
  serve('/calendar', { horizon: '2026-05-31' });
  expect(await screen.findByText(/worked out up to May 31, 2026 only/)).toBeTruthy();
  cleanup();
  serve('/calendar', { horizon: '2026-06-16' });
  await region();
  expect(screen.queryByText(/worked out up to/)).toBeNull();
});

it('shows an account as missing once it is gone, even when it was shown before', async () => {
  const { asked, state } = serve(`/calendar?account=${testId(1)}`);
  await region();
  state.refusal = refusal(404, 'not_found', 'No such account');
  await lookAhead('Next 3 months');
  expect(await screen.findByText('No such account')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Canadian dollars' })).toBeNull();
  // The answer for a month is still at hand from before.
  await lookAhead('Next month');
  await waitFor(() => expect(asked).toHaveLength(3));
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Canadian dollars' })).toBeNull(),
  );
  expect(screen.getByText('No such account')).toBeTruthy();
  state.refusal = null;
  press('Look at the others');
  await region();
});

it('points to the accounts when there are none', async () => {
  serve('/calendar', { accounts: [] });
  expect(await screen.findByText('There is no account to look ahead in')).toBeTruthy();
});

it('shows no amount in privacy mode', async () => {
  serve('/calendar?day=2026-06-01&currency=CAD');
  await screen.findByRole('dialog', { name: 'Jun 1, 2026' });
  expect(document.body.textContent).toMatch(/\$\d/);
  cleanup();
  const history = createMemoryHistory({
    initialEntries: ['/calendar?day=2026-06-01&currency=CAD'],
  });
  render(
    <PrivacyProvider hidden>
      <App router={createAppRouter(history)} />
    </PrivacyProvider>,
  );
  await screen.findByRole('dialog', { name: 'Jun 1, 2026' });
  expect(document.body.textContent).toMatch(/Rent/);
  expect(document.body.textContent).not.toMatch(/\$\d/);
});
