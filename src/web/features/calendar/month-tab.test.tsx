import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type CalendarEntry,
  type CalendarMonth,
  calendarMonthQuery,
  monthGrid,
  totalEntries,
} from '@/shared/calendar';
import { addDays, daysInRange } from '@/shared/dates';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { openPage, press, refusal } from '@/web/features/records/testing';
import { testRow } from '@/web/features/transactions/testing';
import { testId } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const on = '2026-05-17';
const base = { accountId: testId(1), currency: 'CAD' } as const;
const due = (id: number, date: string, amount: number, rest: object = {}) =>
  ({
    ...{ ...base, source: 'occurrence', id: testId(id), seriesId: testId(id), date, amount },
    ...{ name: `Bill ${id}`, kind: 'bill', status: 'upcoming', isEstimate: false },
    ...{ otherAccountId: null, counted: amount },
    ...rest,
  }) as CalendarEntry;
const entered = (id: number, date: string, amount: number, rest: object = {}) =>
  ({
    ...{ ...base, source: 'transaction', id: testId(id), date, amount, counted: amount },
    ...{ name: 'Harbour Bakery', paid: null },
    ...rest,
  }) as CalendarEntry;

const entries = [
  entered(300, '2026-04-30', -700),
  entered(301, '2026-05-01', -120000, {
    paid: { seriesId: testId(1), name: 'Rent', dueDate: '2026-04-30' },
    name: 'Brick Parsnip Rentals',
  }),
  entered(302, '2026-05-01', -900),
  entered(303, '2026-05-01', -100, { name: null }),
  entered(304, '2026-05-01', -200, { name: 'Fourth' }),
  due(305, '2026-05-10', -5000, { name: 'Phone', status: 'overdue', isEstimate: true }),
  due(306, '2026-05-20', -800, { name: 'Gym', status: 'dismissed', counted: 0 }),
  due(307, '2026-05-28', 250000, { name: 'Pay', kind: 'income' }),
  due(308, '2026-05-28', -4000, {
    ...{ name: 'Set aside', kind: 'transfer', otherAccountId: testId(2), counted: 0 },
  }),
];

let isNarrow = false;
beforeEach(() => {
  isNarrow = false;
  const { matchMedia } = window;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(width < 40rem)' ? isNarrow : matchMedia.call(window, query).matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Answers as the server does, from the entries above. */
function serve(path: string, { horizon = '2027-06-30', shown = entries } = {}) {
  const asked: string[] = [];
  const state: { refusal: Response | null; wait: Promise<void> | null; entries: CalendarEntry[] } =
    { refusal: null, wait: null, entries: shown };
  openPage(path, ({ path, method }) => {
    if (path.startsWith('/api/transactions/') && method === 'DELETE') {
      state.entries = state.entries.filter(({ id }) => !path.endsWith(id));
      return {};
    }
    if (path.startsWith('/api/transactions/')) return testRow(301, { notes: 'From the panel' });
    throw new Error(`Not expected: ${path}`);
  });
  const others = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname !== '/api/calendar/month') return others(input, init);
    asked.push(url.search);
    if (state.wait) await state.wait;
    if (state.refusal) return state.refusal;
    const { month = '2026-05' } = calendarMonthQuery.parse(Object.fromEntries(url.searchParams));
    const grid = monthGrid(month);
    const days = Array.from({ length: daysInRange(grid) }, (_, index) => {
      const date = addDays(grid.from, index);
      const own = state.entries.filter((entry) => entry.date === date);
      const isOutside = !date.startsWith(month);
      return { date, isOutside, entries: own, totals: totalEntries(own) };
    });
    const inside = state.entries.filter(({ date }) => date.startsWith(month));
    const answer: CalendarMonth = {
      ...{ today: on, month, horizon, days, totals: totalEntries(inside) },
    };
    return Response.json(answer);
  });
  return { asked, state };
}

const grid = (name = 'May 2026') => screen.findByRole('grid', { name });
const cell = (name: RegExp) => screen.getByRole('gridcell', { name });
const panel = (name: string) => screen.findByRole('dialog', { name });
const key = (name: string) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name });

it('shows the days in weeks from Sunday, with what is on them in words', async () => {
  serve('/calendar?view=month');
  const month = await grid();
  const headings = within(month).getAllByRole('columnheader');
  expect(headings.map((heading) => heading.textContent)?.[0]).toMatch(/^Sun/);
  expect(headings).toHaveLength(7);
  // May 2026 begins on a Friday and touches six weeks.
  expect(within(month).getAllByRole('gridcell')).toHaveLength(42);
  const names = [
    /May 1, 2026, Rent \(Paid\), Harbour Bakery \(Transaction\), .*out \$1,212\.00$/,
    /April 30, 2026, not in May 2026, Harbour Bakery \(Transaction\), out \$7\.00$/,
    /May 10, 2026, Phone \(Overdue\), out \$50\.00$/,
    /May 17, 2026, today, nothing$/,
    /May 20, 2026, Gym \(Dismissed\)$/,
    /May 28, 2026, Pay \(Upcoming\), Set aside \(Upcoming\), in \$2,500\.00$/,
  ];
  for (const name of names) expect(cell(name)).toBeTruthy();
  expect(cell(/May 1, 2026/).textContent).toMatch(/1 more/);
  const heading = screen.getByRole('heading', { name: 'In and out in May 2026' });
  expect(heading.parentElement?.textContent).toMatch(/\+\$2,500\.00-?.?\$1,262\.00$/);
});

it('moves between days with the arrow keys, opens one, and gives the focus back', async () => {
  serve('/calendar?view=month');
  await grid();
  const stops = () =>
    screen.getAllByRole('gridcell').filter((each) => each.getAttribute('tabindex') === '0');
  expect(stops()).toEqual([cell(/May 17, 2026/)]);
  cell(/May 17, 2026/).focus();
  key('ArrowLeft');
  expect(document.activeElement).toBe(cell(/May 16, 2026/));
  key('ArrowUp');
  key('ArrowUp');
  expect(document.activeElement).toBe(cell(/May 2, 2026/));
  key('ArrowLeft');
  key('ArrowRight');
  key('ArrowLeft');
  expect(document.activeElement).toBe(cell(/May 1, 2026/));
  await waitFor(() => expect(stops()).toEqual([cell(/May 1, 2026/)]));
  key('Enter');
  const open = await panel('May 1, 2026');
  expect(within(open).getAllByRole('listitem')).toHaveLength(4);
  key('Escape');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(cell(/May 1, 2026/)));
});

it('stays on the edge of the grid', async () => {
  serve('/calendar?view=month');
  await grid();
  const [first] = screen.getAllByRole('gridcell');
  first?.focus();
  key('ArrowLeft');
  key('ArrowUp');
  expect(document.activeElement).toBe(first);
});

it('says of each thing on a day what it is, and leads to its transaction', async () => {
  serve(`/calendar?view=month&day=2026-05-01`);
  const open = await panel('May 1, 2026');
  const [rent, , unnamed] = within(open).getAllByRole('listitem');
  expect(rent?.textContent).toMatch(/^Rent.*\$1,200\.00Paid, was due Apr 30, 2026 · Everyday Paid/);
  expect(unnamed?.textContent).toMatch(/^No payee/);
  const link = within(open).getByRole('link', { name: /Open in Transactions/ });
  const params = new URL((link as HTMLAnchorElement).href).searchParams;
  expect(Object.fromEntries(params)).toEqual({ date: '2026-05-01..2026-05-01' });
  press('Open transaction: Rent');
  const editor = await screen.findByRole('dialog', { name: 'Edit transaction' });
  expect(within(editor).getByLabelText<HTMLInputElement>('Notes').value).toBe('From the panel');
});

it('marks what is overdue, dismissed or an estimate, and explains what is not counted', async () => {
  serve('/calendar?view=month&day=2026-05-10');
  const overdue = await panel('May 10, 2026');
  expect(overdue.textContent).toMatch(/Phone.*Bill · Everyday Overdue.*Estimate/);
  expect(within(overdue).queryByRole('link')).toBeNull();
  expect(overdue.textContent).not.toMatch(/not in the totals/);
  cleanup();
  serve('/calendar?view=month&day=2026-05-20');
  const dismissed = await panel('May 20, 2026');
  expect(dismissed.textContent).toMatch(/Gym.*Dismissed/);
  expect(dismissed.textContent).not.toMatch(/not in the totals/);
  cleanup();
  serve('/calendar?view=month&day=2026-05-28');
  const moved = await panel('May 28, 2026');
  expect(moved.textContent).toMatch(/Set aside.*Transfer to Old savings/);
  expect(moved.textContent).toMatch(/not in the totals/);
});

it('goes to other months and back to this one', async () => {
  const { asked } = serve('/calendar?view=month');
  await grid();
  press('Next month');
  await grid('June 2026');
  press('Previous month');
  await grid('May 2026');
  press('Previous month');
  await grid('April 2026');
  expect(new Set(asked)).toEqual(new Set(['', '?month=2026-06', '?month=2026-04']));
});

it('lists the days that have something on a narrow screen', async () => {
  isNarrow = true;
  serve('/calendar?view=month');
  const agenda = await screen.findByRole('list', { name: 'May 2026' });
  expect(screen.queryByRole('grid')).toBeNull();
  const days = within(agenda).getAllByRole('button');
  expect(days.map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/May 1, 2026$/),
    expect.stringMatching(/May 10, 2026$/),
    expect.stringMatching(/May 20, 2026$/),
    expect.stringMatching(/May 28, 2026$/),
  ]);
  fireEvent.click(days[1] as HTMLElement);
  expect((await panel('May 10, 2026')).textContent).toMatch(/Phone/);
  cleanup();
  serve('/calendar?view=month&month=2026-09');
  expect(await screen.findByText('Nothing in September 2026.')).toBeTruthy();
});

it('says from which day on repeating items are missing in the month', async () => {
  serve('/calendar?view=month&month=2026-07', { horizon: '2026-07-10' });
  expect(await screen.findByText(/worked out up to Jul 10, 2026 only/)).toBeTruthy();
  cleanup();
  serve('/calendar?view=month&month=2026-07', { horizon: '2026-07-31' });
  await grid('July 2026');
  expect(screen.queryByText(/worked out up to/)).toBeNull();
});

it('shows an account as missing in the month too, with an answer at hand', async () => {
  const { state } = serve(`/calendar?view=month&account=${testId(1)}`);
  await grid();
  press('Next month');
  await grid('June 2026');
  state.refusal = refusal(404, 'not_found', 'No such account');
  press('Previous month');
  expect(await screen.findByText('No such account')).toBeTruthy();
  expect(screen.queryByRole('grid')).toBeNull();
});

it('sets apart the month from before, and does not bring it back after an error', async () => {
  const { state } = serve('/calendar?view=month');
  const stale = (await grid()).closest('[aria-busy]') as HTMLElement;
  let release = () => {};
  state.wait = new Promise((resolve) => {
    release = resolve;
  });
  press('Next month');
  await waitFor(() => expect(stale.hasAttribute('inert')).toBe(true));
  expect(stale.className).toMatch(/opacity-60/);
  // Not even when a day of it is asked for all the same: June has it too.
  fireEvent.click(cell(/May 31, 2026/));
  await act(async () => {});
  expect(screen.queryByRole('dialog')).toBeNull();
  state.refusal = refusal(404, 'not_found', 'No such account');
  release();
  expect(await screen.findByText('No such account')).toBeTruthy();
  state.refusal = null;
  state.wait = new Promise(() => {});
  press('Look at the others');
  press('Previous month');
  expect(await screen.findByText('Loading the calendar')).toBeTruthy();
  expect(screen.queryByRole('grid')).toBeNull();
});

it('keeps the focus in the panel after a deletion, and near the days when the day is gone', async () => {
  isNarrow = true;
  // The only thing on its day, so that the day leaves the list with it.
  serve('/calendar?view=month', {
    shown: entries.filter(({ id }) => id === testId(301) || id === testId(307)),
  });
  const agenda = await screen.findByRole('list', { name: 'May 2026' });
  const [day] = within(agenda).getAllByRole('button') as [HTMLElement];
  day.focus();
  fireEvent.click(day);
  const open = await panel('May 1, 2026');
  const opener = within(open).getByRole('button', { name: 'Open transaction: Rent' });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole('dialog', { name: 'Edit transaction' });
  press('Delete');
  await within(open).findByText('Nothing is on this day.');
  const title = within(open).getByRole('heading', { name: 'May 1, 2026' });
  await waitFor(() => expect(document.activeElement).toBe(title));
  press('Close');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const heading = screen.getByRole('heading', { name: 'In and out in May 2026' });
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

it('keeps the accounts from one view to the other, and closes the day', async () => {
  serve(`/calendar?view=month&account=${testId(1)}`);
  await grid();
  const tab = screen.getByRole('tab', { name: 'Projected balance' });
  expect(screen.getByRole('tab', { name: 'Month' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(tab);
  await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
  expect(screen.getByRole('combobox', { name: /Accounts/ }).textContent).toMatch(/Everyday/);
  expect(screen.queryByRole('grid')).toBeNull();
});

it('shows no amount in privacy mode, not even in the name of a day', async () => {
  serve('/calendar?view=month&day=2026-05-01');
  await panel('May 1, 2026');
  cleanup();
  const history = createMemoryHistory({
    initialEntries: ['/calendar?view=month&day=2026-05-01'],
  });
  const { container } = render(
    <PrivacyProvider hidden>
      <App router={createAppRouter(history)} />
    </PrivacyProvider>,
  );
  expect((await panel('May 1, 2026')).textContent).toMatch(/Rent/);
  expect(container.innerHTML).toMatch(/out amount hidden/);
  expect(document.body.innerHTML).not.toMatch(/\$\d/);
});
