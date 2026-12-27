import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type CalendarEntry,
  type CalendarMonth,
  calendarMonthQuery,
  inAndOut,
  monthGrid,
  totalEntries,
} from '@/shared/calendar';
import type { WeekStart } from '@/shared/data';
import { addDays, daysInRange } from '@/shared/dates';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { openPage, press, refusal } from '@/web/features/records/testing';
import { testRow } from '@/web/features/transactions/testing';
import { testId } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const preferences = vi.hoisted(() => ({ weekStart: 'sunday' }));
vi.mock('@/web/lib/load-preferences', async () => {
  const { initialPreferences } = await import('@/shared/data');
  return { loadPreferences: async () => ({ ...initialPreferences, ...preferences }) };
});

const on = '2026-05-17';
const base = { accountId: testId(1), currency: 'CAD' } as const;
const due = (id: number, date: string, amount: number, rest: object = {}) =>
  ({
    ...{ ...base, source: 'occurrence', id: testId(id), seriesId: testId(id), date, amount },
    ...{ name: `Bill ${id}`, kind: 'bill', status: 'upcoming', isEstimate: false },
    ...{ otherAccountId: null, counted: inAndOut([amount]) },
    ...rest,
  }) as CalendarEntry;
const entered = (id: number, date: string, amount: number, rest: object = {}) =>
  ({
    ...{ ...base, source: 'transaction', id: testId(id), date, amount },
    counted: inAndOut([amount]),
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
  due(306, '2026-05-20', -800, { name: 'Gym', status: 'dismissed', counted: inAndOut([]) }),
  due(307, '2026-05-28', 250000, { name: 'Pay', kind: 'income' }),
  due(308, '2026-05-28', -4000, {
    ...{ name: 'Set aside', kind: 'transfer', otherAccountId: testId(2), counted: inAndOut([]) },
  }),
];

let isNarrow = false;
beforeEach(() => {
  isNarrow = false;
  preferences.weekStart = 'sunday';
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
  const state: {
    refusal: Response | null;
    wait: Promise<void> | null;
    entries: CalendarEntry[];
    today: string;
    weekStart: WeekStart;
  } = { refusal: null, wait: null, entries: shown, today: on, weekStart: 'sunday' };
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
    const { month = state.today.slice(0, 7) } = calendarMonthQuery.parse(
      Object.fromEntries(url.searchParams),
    );
    const grid = monthGrid(month, state.weekStart);
    const days = Array.from({ length: daysInRange(grid) }, (_, index) => {
      const date = addDays(grid.from, index);
      const own = state.entries.filter((entry) => entry.date === date);
      const isOutside = !date.startsWith(month);
      return { date, isOutside, entries: own, totals: totalEntries(own) };
    });
    const inside = state.entries.filter(({ date }) => date.startsWith(month));
    const answer: CalendarMonth = {
      ...{ today: state.today, month, horizon, days, totals: totalEntries(inside) },
    };
    return Response.json(answer);
  });
  return { asked, state };
}

const openPageAgain = (path = '/calendar?view=month') =>
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
const grid = (name = 'May 2026') => screen.findByRole('grid', { name });
const cell = (name: RegExp) => screen.getByRole('gridcell', { name });
const panel = (name: string) => screen.findByRole('dialog', { name });
const key = (name: string) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name });

it('says how a transfer counts of which only one side is recorded', async () => {
  serve('/calendar?view=month');
  await screen.findByText(
    'A transfer with only one side recorded counts in one account until you enter the other.',
  );
});

it('shows the days in weeks from Sunday, with what is on them in words', async () => {
  serve('/calendar?view=month');
  const month = await grid();
  const headings = within(month).getAllByRole('columnheader');
  expect(headings.map((heading) => heading.textContent)?.[0]).toMatch(/^Sun/);
  expect(headings).toHaveLength(7);
  // May 2026 begins on a Friday and touches six weeks.
  expect(within(month).getAllByRole('gridcell')).toHaveLength(42);
  const names = [
    /May 1, 2026, 4 items, out \$1,212\.00, Rent \(Paid\), Harbour Bakery \(Transaction\), No payee \(Transaction\), 1 more$/,
    /April 30, 2026, not in May 2026, 1 item, out \$7\.00, Harbour Bakery \(Transaction\)$/,
    /May 10, 2026, 1 item, out \$50\.00, Phone \(Overdue\)$/,
    /May 17, 2026, today, nothing$/,
    /May 20, 2026, 1 item, Gym \(Dismissed\)$/,
    /May 28, 2026, 2 items, in \$2,500\.00, Pay \(Upcoming\), Set aside \(Upcoming\)$/,
  ];
  for (const name of names) expect(cell(name)).toBeTruthy();
  expect(cell(/May 1, 2026/).textContent).toMatch(/1 more/);
  const heading = screen.getByRole('heading', { name: 'In and out in May 2026' });
  expect(heading.parentElement?.textContent).toMatch(/\+\$2,500\.00-?.?\$1,262\.00$/);
});

it('begins each week on the day that the preferences say, also for the keys', async () => {
  const { state } = serve('/calendar?view=month');
  state.weekStart = 'monday';
  const month = await grid();
  const headings = within(month).getAllByRole('columnheader');
  expect([headings[0], headings.at(-1)].map((heading) => heading?.textContent)).toEqual([
    expect.stringMatching(/^Mon/),
    expect.stringMatching(/^Sun/),
  ]);
  cell(/May 13, 2026/).focus();
  key('Home');
  expect(document.activeElement).toBe(cell(/May 11, 2026/));
  key('End');
  expect(document.activeElement).toBe(cell(/May 17, 2026/));
});

it('goes by the same first day for whether the weeks of a month have the open day', async () => {
  const path = '/calendar?view=month&month=2026-05&day=2026-06-03';
  const { asked } = serve(path);
  await panel('Jun 3, 2026');
  expect(asked).toEqual(['?month=2026-05']);
  cleanup();
  // The weeks of May from Monday on end with May 31.
  preferences.weekStart = 'monday';
  const later = serve(path);
  later.state.weekStart = 'monday';
  await panel('Jun 3, 2026');
  expect(later.asked).toEqual(['?month=2026-06']);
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

it('says what its keys do, and goes to the ends of the week and to other months', async () => {
  const { asked } = serve('/calendar?view=month&month=2026-03');
  const help = document.getElementById(
    (await grid('March 2026')).getAttribute('aria-describedby') ?? '',
  );
  expect(help?.textContent).toMatch(/Home and End.*week.*Page Up and Page Down.*month.*Enter/);
  cell(/March 31, 2026/).focus();
  key('Home');
  expect(document.activeElement).toBe(cell(/March 29, 2026/));
  key('End');
  expect(document.activeElement).toBe(cell(/April 4, 2026, not in/));
  key('ArrowUp');
  key('ArrowLeft');
  key('ArrowDown');
  key('ArrowLeft');
  key('ArrowLeft');
  key('ArrowLeft');
  expect(document.activeElement).toBe(cell(/March 31, 2026/));
  key('PageUp');
  await grid('February 2026');
  // February is shorter.
  await waitFor(() => expect(document.activeElement).toBe(cell(/February 28, 2026/)));
  key('PageDown');
  await grid('March 2026');
  await waitFor(() => expect(document.activeElement).toBe(cell(/March 28, 2026/)));
  // The second is pressed before the page has turned.
  key('PageDown');
  key('PageDown');
  await grid('May 2026');
  await waitFor(() => expect(document.activeElement).toBe(cell(/May 28, 2026/)));
  expect(asked).not.toContain('?month=2026-06');
});

/** Lets answers wait until `release`. */
function hold(state: { wait: Promise<void> | null }) {
  let release = () => {};
  state.wait = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    state.wait = null;
    release();
  };
}
/** Waits until the grid is `inert`, which takes the focus from it. The test DOM leaves it there. */
async function loseFocus() {
  await waitFor(() => expect(document.querySelector('[aria-busy=true]')).toBeTruthy());
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
}

it('goes on from the month that is loading, once for each press', async () => {
  const { state } = serve('/calendar?view=month&month=2026-03');
  await grid('March 2026');
  cell(/March 31, 2026/).focus();
  const release = hold(state);
  key('PageDown');
  await loseFocus();
  // `false` when the page does not scroll with it.
  expect(key('PageDown')).toBe(false);
  expect(key('PageDown')).toBe(false);
  expect(key('PageUp')).toBe(false);
  // Held down, it would go through the years, with a request for each month.
  expect(fireEvent.keyDown(document.body, { key: 'PageDown', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(document.body, { key: 'PageDown', ctrlKey: true })).toBe(true);
  release();
  await grid('May 2026');
  await waitFor(() => expect(document.activeElement).toBe(cell(/May 30, 2026/)));
  // Nothing is loading, so the key is the browser's again.
  (document.activeElement as HTMLElement).blur();
  expect(key('PageDown')).toBe(true);
  await act(async () => {});
  expect(screen.getByRole('grid', { name: 'May 2026' })).toBeTruthy();
});

it('leaves the key to whoever went elsewhere while the month is loading', async () => {
  const { state } = serve('/calendar?view=month&month=2026-03');
  await grid('March 2026');
  cell(/March 10, 2026/).focus();
  const release = hold(state);
  key('PageDown');
  await loseFocus();
  const tab = screen.getByRole('tab', { name: 'Month' });
  tab.focus();
  expect(key('PageDown')).toBe(true);
  release();
  await grid('April 2026');
  expect(document.activeElement).toBe(tab);
  // Nor does the day take the focus later on.
  tab.blur();
  press('Next month');
  await grid('May 2026');
  press('Previous month');
  await grid('April 2026');
  expect(document.activeElement).toBe(document.body);
});

it('goes to the way to try again when a month fails, and back to its day after that', async () => {
  const { state } = serve('/calendar?view=month&month=2026-03');
  await grid('March 2026');
  cell(/March 12, 2026/).focus();
  state.refusal = refusal(400, 'validation', 'That did not work');
  key('PageDown');
  const again = await screen.findByRole('button', { name: 'Try again' });
  await waitFor(() => expect(document.activeElement).toBe(again));
  // It fails once more.
  const release = hold(state);
  fireEvent.click(again);
  await screen.findByText('Loading the calendar');
  release();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' })),
  );
  state.refusal = null;
  press('Try again');
  await grid('April 2026');
  await waitFor(() => expect(document.activeElement).toBe(cell(/April 12, 2026/)));
});

it('takes no focus when it fails at the start, but gives it a place after that', async () => {
  const { state } = serve('/calendar?view=month');
  state.refusal = refusal(400, 'validation', 'That did not work');
  cleanup();
  openPageAgain();
  const again = await screen.findByRole('button', { name: 'Try again' });
  expect(document.activeElement).toBe(document.body);
  state.refusal = null;
  again.focus();
  fireEvent.click(again);
  await grid();
  await waitFor(() => expect(document.activeElement).toBe(cell(/May 17, 2026/)));
});

it('keeps the focus near when an account is gone', async () => {
  const { state } = serve(`/calendar?view=month&account=${testId(1)}`);
  await grid();
  cell(/May 12, 2026/).focus();
  state.refusal = refusal(404, 'not_found', 'No such account');
  key('PageDown');
  const others = await screen.findByRole('button', { name: 'Look at the others' });
  await waitFor(() => expect(document.activeElement).toBe(others));
  state.refusal = null;
  fireEvent.click(others);
  await grid('June 2026');
  await waitFor(() => expect(document.activeElement).toBe(cell(/June 12, 2026/)));
});

it('begins on a day of the month it shows, and leaves the focus where it went', async () => {
  serve('/calendar?view=month');
  await grid();
  fireEvent.focus(cell(/May 31, 2026/));
  const next = screen.getByRole('button', { name: 'Next month' });
  next.focus();
  fireEvent.click(next);
  const june = await grid('June 2026');
  const stops = within(june)
    .getAllByRole('gridcell')
    .filter((each) => each.getAttribute('tabindex') === '0');
  expect(stops).toEqual([cell(/June 1, 2026/)]);
  expect(document.activeElement).toBe(next);
});

it('stays in the years that the calendar has', async () => {
  const { asked } = serve('/calendar?view=month&month=2199-12');
  await grid('December 2199');
  cell(/December 31, 2199/).focus();
  key('PageDown');
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next month' }).disabled).toBe(true);
  expect(document.activeElement).toBe(cell(/December 31, 2199/));
  cleanup();
  serve('/calendar?view=month&month=1900-01');
  await grid('January 1900');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous month' }).disabled).toBe(
    true,
  );
  cleanup();
  // A mistyped year is this month.
  for (const wrong of ['month=0050-01', 'month=9999-12', 'day=0050-01-15']) {
    serve(`/calendar?view=month&${wrong}`);
    await grid();
    cleanup();
  }
  expect(asked).toEqual(['?month=2199-12']);
});

it('stays on an open day when the month turns, and is on this month again after it', async () => {
  isNarrow = true;
  const { state } = serve('/calendar?view=month');
  const comeBack = () => fireEvent(window, new Event('visibilitychange'));
  const agenda = await screen.findByRole('list', { name: 'May 2026' });
  const [day] = within(agenda).getAllByRole('button') as [HTMLElement];
  // Pressed in Safari, which does not give a button the focus.
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(day);
  const open = await panel('May 1, 2026');
  state.today = '2026-06-01';
  state.entries = state.entries.filter(({ id }) => id !== testId(304));
  // Until the answer of the new day is there.
  await waitFor(() => {
    comeBack();
    expect(within(open).getAllByRole('listitem')).toHaveLength(3);
  });
  state.today = on;
  state.entries = entries;
  await waitFor(() => {
    comeBack();
    expect(within(open).getAllByRole('listitem')).toHaveLength(4);
  });
  press('Close');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(day));
  state.today = '2026-06-01';
  await waitFor(() => {
    comeBack();
    expect(screen.getByRole('heading', { name: 'In and out in June 2026' })).toBeTruthy();
  });
});

it('opens a day with nothing to load, also one of the month before', async () => {
  const { state } = serve('/calendar?view=month');
  await grid();
  state.wait = new Promise(() => {});
  fireEvent.click(cell(/April 30, 2026/));
  expect((await panel('Apr 30, 2026')).textContent).toMatch(/Harbour Bakery/);
  expect(screen.getByText('In and out in May 2026')).toBeTruthy();
});

it('shows the month of a day that a link opens', async () => {
  for (const search of ['day=2026-09-15', 'day=2026-09-15&month=2026-05']) {
    serve(`/calendar?view=month&${search}`);
    await panel('Sep 15, 2026');
    await screen.findByText('In and out in September 2026');
    cleanup();
  }
  // Unless it is in one of the weeks shown.
  serve('/calendar?view=month&day=2026-04-30&month=2026-05');
  await panel('Apr 30, 2026');
  await screen.findByText('In and out in May 2026');
});

it('leads back to this month by the date of the server', async () => {
  // Another one than this machine's.
  serve('/calendar?view=month&month=2026-08');
  await grid('August 2026');
  fireEvent.click(screen.getByRole('button', { name: /^August 2026/ }));
  await screen.findByRole('dialog', { name: 'Choose a month' });
  press('This month');
  await grid('May 2026');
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
  const series = within(rent as HTMLElement).getByRole('link', { name: 'Rent' });
  expect(series.getAttribute('href')).toBe(`/recurring/${testId(1)}`);
  expect(within(unnamed as HTMLElement).queryByRole('link')).toBeNull();
  const link = within(open).getByRole('link', { name: /Open in Transactions/ });
  const params = new URL((link as HTMLAnchorElement).href).searchParams;
  expect(Object.fromEntries(params)).toEqual({ date: '2026-05-01..2026-05-01' });
  cleanup();
  serve(`/calendar?view=month&day=2026-05-01&account=${testId(1)}.${testId(2)}`);
  const some = within(await panel('May 1, 2026')).getByRole('link', { name: /Open in/ });
  expect(Object.fromEntries(new URL((some as HTMLAnchorElement).href).searchParams)).toEqual({
    date: '2026-05-01..2026-05-01',
    account: `${testId(1)}.${testId(2)}`,
  });
  cleanup();
  serve('/calendar?view=month&day=2026-05-01');
  await panel('May 1, 2026');
  press('Open transaction: Rent');
  const editor = await screen.findByRole('dialog', { name: 'Edit transaction' });
  expect(within(editor).getByLabelText<HTMLInputElement>('Notes').value).toBe('From the panel');
});

it('marks what is overdue, dismissed or an estimate, and explains what is not counted', async () => {
  serve('/calendar?view=month&day=2026-05-10');
  const overdue = await panel('May 10, 2026');
  expect(overdue.textContent).toMatch(/Phone.*Bill · Everyday Overdue.*Estimate/);
  expect(within(overdue).getAllByRole('link'), 'none to transactions').toHaveLength(1);
  within(overdue).getByRole('link', { name: 'Phone' });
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
  serve(`/calendar?view=month&account=${testId(1)}&day=2026-05-01`);
  await panel('May 1, 2026');
  // Behind the panel, but a press can come from a script or a screen reader.
  const tab = screen.getByRole('tab', { name: 'Projected balance', hidden: true });
  expect(
    screen.getByRole('tab', { name: 'Month', hidden: true }).getAttribute('aria-selected'),
  ).toBe('true');
  fireEvent.click(tab);
  await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
  expect(screen.getByRole('combobox', { name: /Accounts/ }).textContent).toMatch(/Everyday/);
  expect(screen.queryByRole('grid')).toBeNull();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('tab', { name: 'Month' }));
  await grid();
  expect(screen.queryByRole('dialog')).toBeNull();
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

it('has a refund that is expected, in words, with a link to all of them', async () => {
  const refund = (id: number, date: string, status: string, name: string | null) =>
    ({
      ...{ ...base, source: 'refund', id: testId(id), date, status, name },
      ...{ amount: 8000, counted: inAndOut([8000]) },
    }) as CalendarEntry;
  serve('/calendar?view=month', {
    shown: [
      refund(310, '2026-05-10', 'overdue', 'Left Radish Shoes'),
      refund(311, '2026-05-20', 'upcoming', null),
    ],
  });
  await grid();
  expect(cell(/May 10, 2026, 1 item, in \$80\.00, Left Radish Shoes \(Overdue\)$/)).toBeTruthy();
  const day = cell(/May 20, 2026, 1 item, in \$80\.00, Refund \(Upcoming\)$/);
  fireEvent.click(day);
  const item = within(await panel('May 20, 2026')).getByRole('listitem');
  expect(item.textContent).toMatch(/^Refund\+\$80\.00Expected refund · .*Upcoming$/);
  expect(within(item).queryByRole('button')).toBeNull();
  expect(within(item).getByRole('link').getAttribute('href')).toBe('/calendar/refunds');
});
