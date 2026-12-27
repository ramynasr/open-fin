import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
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
  const state: {
    refusal: Response | null;
    /** Holds back each projection until it is settled. */
    wait: Promise<void> | null;
    events: ExpectedEvent[];
    today: string;
    transaction: () => object | Promise<object>;
  } = {
    ...{ refusal: null, wait: null, events, today: on },
    transaction: () => testRow(203, { notes: 'Ahead' }),
  };
  openPage(path, ({ path, method }) => {
    if (path === `/api/transactions/${testId(203)}`) {
      if (method === 'GET') return state.transaction();
      state.events = state.events.filter(({ id }) => id !== testId(203));
      return {};
    }
    throw new Error(`Not expected: ${path}`);
  });
  const others = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname !== '/api/calendar/projection') return others(input, init);
    asked.push(url.search);
    if (state.wait) await state.wait;
    if (state.refusal) return state.refusal;
    const { span, overdue } = projectionQuery.parse(Object.fromEntries(url.searchParams));
    const { today } = state;
    const range = spanRange(span, today);
    const counted = state.events.filter(({ date }) => overdue !== 'out' || date >= today);
    return Response.json({
      ...{ today, range, horizon: horizon ?? '2027-06-30' },
      overdue: state.events.filter(({ date }) => date < today).length,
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
const chartDays = async (name?: string) => {
  const chart = within(await region(name)).getByRole('figure', { name: /^Projected balance/ });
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

/** Holds back what is asked for from here on. The answer lets it through. */
function holdBack(state: ReturnType<typeof serve>['state']) {
  let release = () => {};
  state.wait = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    state.wait = null;
    release();
  };
}
/** Coming back to the window, which asks for everything on the page again. */
const comeBack = () => fireEvent(window, new Event('visibilitychange'));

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
  // Each leads to its series, and none to transactions.
  const links = within(panel).getAllByRole('link');
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Rent', expect.stringMatching(/^\/recurring\/[^/]+$/)],
    ['Refund club', expect.stringMatching(/^\/recurring\/[^/]+$/)],
  ]);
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

it('sets apart the figures of the choice from before, and opens no day of them', async () => {
  const { state } = serve('/calendar');
  const stale = (await region()).closest('[aria-busy]') as HTMLElement;
  expect(stale.hasAttribute('inert')).toBe(false);
  const release = holdBack(state);
  await lookAhead('Next 2 months');
  await waitFor(() => expect(stale.getAttribute('aria-busy')).toBe('true'));
  expect(stale.hasAttribute('inert')).toBe(true);
  expect(stale.className).toMatch(/opacity-60/);
  expect(screen.getByRole('switch', { name: 'Leave out overdue' })).toBeTruthy();
  // Not even when it is asked for all the same.
  fireEvent.click(within(stale).getAllByRole('button')[1] as HTMLElement);
  await act(async () => {});
  expect(screen.queryByRole('dialog')).toBeNull();
  release();
  expect(await screen.findByRole('dialog', { name: 'Jun 1, 2026' })).toBeTruthy();
  expect(stale.hasAttribute('inert')).toBe(false);
});

it('does not bring back what it showed of a missing account while the others load', async () => {
  const { state } = serve('/calendar');
  await region();
  await lookAhead('Next 2 months');
  await waitFor(async () => expect(await rows()).toHaveLength(5));
  state.refusal = refusal(404, 'not_found', 'No such account');
  await lookAhead('Next 3 months');
  await screen.findByText('No such account');
  const release = holdBack(state);
  state.refusal = null;
  // Both the last answer and the one still at hand can have the missing account in them.
  for (const span of ['Next month', 'Next 6 months']) {
    await lookAhead(span);
    expect(await screen.findByText('Loading what is to come')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Canadian dollars' })).toBeNull();
  }
  release();
  await region();
});

it('opens no day unasked when a longer range has it', async () => {
  serve('/calendar?day=2026-07-01&currency=CAD');
  await region();
  expect(screen.queryByRole('dialog')).toBeNull();
  await lookAhead('Next 2 months');
  await waitFor(async () => expect(await rows()).toHaveLength(5));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['before', 'after'])(
  'keeps the focus in the panel when the transaction leaves its day %s the editor is gone',
  async (order) => {
    const { state } = serve('/calendar');
    // From the list, which is what would take the focus otherwise.
    const table = within(await region()).getByRole('grid', { name: /known to come/ });
    table.focus();
    fireEvent.click(within(table).getByText('Harbour Bakery'));
    const panel = await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
    const opener = within(panel).getByRole('button', { name: 'Open transaction' });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Edit transaction' });
    const release = order === 'after' ? holdBack(state) : () => {};
    const remove = screen.getByRole('button', { name: 'Delete' });
    remove.focus();
    fireEvent.click(remove);
    if (order === 'after') await waitFor(() => expect(document.activeElement).toBe(opener));
    release();
    await within(panel).findByText('Nothing is known to come on this day.');
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    const title = within(panel).getByRole('heading', { name: 'Jun 5, 2026' });
    await waitFor(() => expect(document.activeElement).toBe(title));
  },
);

it('gives the focus back to the button when the transaction stays', async () => {
  serve('/calendar?day=2026-06-05&currency=CAD');
  await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
  press('Open transaction');
  await screen.findByRole('dialog', { name: 'Edit transaction' });
  press('Cancel');
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open transaction' })),
  );
});

it('puts the focus on the figures when what opened the day is gone', async () => {
  const { state } = serve('/calendar');
  const day = (await chartDays())[2] as HTMLElement;
  day.focus();
  fireEvent.click(day);
  await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
  state.events = state.events.filter(({ id }) => id !== testId(203));
  comeBack();
  await screen.findByText('Nothing is known to come on this day.');
  press('Close');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() =>
    expect(document.activeElement?.textContent).toMatch(/^At the end of each day/),
  );
});

it.each(['a press', 'a link'])(
  'puts it on the figures of the same currency, after %s',
  async (how) => {
    const events = [
      entered(203, '2026-06-05', 90000),
      due(210, '2026-06-05', -100, { accountId: card.id }),
    ];
    const search = how === 'a link' ? '?day=2026-06-05&currency=USD' : '';
    const { state } = serve(`/calendar${search}`, { events, accounts: [everyday, card] });
    if (how === 'a press') {
      const [day] = (await chartDays('US dollars')) as [HTMLElement];
      day.focus();
      fireEvent.click(day);
    }
    await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
    state.events = [];
    comeBack();
    await screen.findByText('Nothing is known to come on this day.');
    press('Close');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement?.textContent).toMatch(/^At the end of each day/),
    );
    const section = document.activeElement?.closest('section');
    expect(section?.getAttribute('aria-label')).toBe('US dollars');
  },
);

it('says how a transfer counts of which only one side is recorded', async () => {
  serve('/calendar');
  await rows();
  expect(document.body.textContent).toContain(
    'A transfer paid ahead with only one side recorded counts in one account until you enter the other.',
  );
});

it('says so when it cannot refresh, and keeps the figures and the focus', async () => {
  const { state } = serve('/calendar');
  const before = await rows();
  expect(screen.queryByRole('alert')).toBeNull();
  state.refusal = refusal(500, 'internal', 'Something went wrong on the server');
  comeBack();
  const note = await screen.findByRole('alert');
  expect(note.textContent).toMatch(/could not refresh, so what it shows may be out of date/);
  expect(await rows()).toEqual(before);
  state.refusal = null;
  state.events = [];
  const retry = within(note).getByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(document.activeElement?.textContent).toMatch(/^At the end of each day/);
});

it('no longer counts what was overdue in an account that is gone', async () => {
  const { state } = serve(`/calendar?account=${testId(1)}`);
  await screen.findByRole('switch', { name: 'Leave out overdue (1)' });
  // The answer from before is still at hand.
  state.refusal = refusal(404, 'not_found', 'No such account');
  comeBack();
  await screen.findByText('No such account');
  expect(screen.getByRole('switch', { name: 'Leave out overdue' })).toBeTruthy();
});

it('keeps what is typed into a transaction when its day passes', async () => {
  const { asked, state } = serve('/calendar?day=2026-06-05&currency=CAD');
  await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
  press('Open transaction');
  const editor = await screen.findByRole('dialog', { name: 'Edit transaction' });
  const notes = within(editor).getByLabelText<HTMLInputElement>('Notes');
  fireEvent.change(notes, { target: { value: 'Typed at midnight' } });
  state.today = '2026-06-06';
  comeBack();
  await waitFor(() => expect(asked).toHaveLength(2));
  await screen.findByText(/^Lowest point, /);
  await act(async () => {});
  expect(screen.getByLabelText<HTMLInputElement>('Notes').value).toBe('Typed at midnight');
  // There is no such day any more, so the panel goes with the editor.
  press('Cancel');
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByLabelText('Notes')).toBeNull());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it.each([
  ['a transaction', () => testRow(203)],
  ['an error', () => refusal(404, 'not_found', 'No such transaction')],
])('shows nothing of %s that arrives after the panel is closed', async (_, answer) => {
  const error = vi.spyOn(toast, 'error');
  const { state } = serve('/calendar?day=2026-06-05&currency=CAD');
  await screen.findByRole('dialog', { name: 'Jun 5, 2026' });
  let arrive = () => {};
  state.transaction = () =>
    new Promise<object>((resolve) => {
      arrive = () => resolve(answer());
    });
  press('Open transaction');
  press('Close');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act(async () => arrive());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(error).not.toHaveBeenCalled();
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

it('has a refund that is expected, in words, with nothing to open', async () => {
  const refund = (id: number, date: string, name: string | null): ExpectedEvent => ({
    ...{ source: 'refund', id: testId(id), refundId: testId(id), name },
    ...{ accountId: everyday.id, date, amount: 8000 },
  });
  serve('/calendar', {
    events: [refund(210, '2026-05-10', 'Left Radish Shoes'), refund(211, '2026-06-01', null)],
  });
  const [overdue, named] = await rows();
  expect(overdue).toMatch(/Left Radish Shoes.*Expected refund.*\$80\.00/);
  expect(overdue).toMatch(/Overdue/);
  expect(named).toMatch(/Refund.*Expected refund.*\$80\.00/);
  expect(screen.getByRole('switch', { name: 'Leave out overdue (1)' })).toBeTruthy();

  fireEvent.click(within(await region()).getByText('Left Radish Shoes'));
  const panel = within(await screen.findByRole('dialog'));
  expect(panel.getByRole('listitem').textContent).toMatch(/Expected refund · /);
  expect(panel.queryByRole('button', { name: /^Open transaction/ })).toBeNull();
});
