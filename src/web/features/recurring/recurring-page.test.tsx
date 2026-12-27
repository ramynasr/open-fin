import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '@/shared/dates';
import type { DetectedSeries, Occurrence, RecurringList, Series } from '@/shared/recurring';
import { App } from '@/web/app';
import { formatDate } from '@/web/lib/date-text';
import { browserAhead, letMessagesGo, testId, testReference, withRestore } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { refusal, type SentRequest, stubServer } from '../accounts/testing';
import { testRow } from '../transactions/testing';
import { testDetected, testOccurrence, testSeries } from './testing';

const setNow = (date: string) =>
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${date}T12:00:00`) });

beforeEach(() => {
  setNow('2026-03-09');
  // happy-dom does no layout, and the table draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(4000);
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
letMessagesGo();

const zero = { income: 0, bill: 0, subscription: 0, transfer: 0 };
const pay = {
  seriesId: testId(201),
  name: 'Pay',
  kind: 'income',
  amount: 250_000,
} satisfies Partial<Occurrence>;
const hosting = {
  ...{ seriesId: testId(202), name: 'Hosting', kind: 'subscription', amount: -1200 },
  ...{ currency: 'USD', accountId: testId(3) },
} satisfies Partial<Occurrence>;
const everySeries = () => [
  testSeries(201, { name: 'Pay', kind: 'income', amount: 250_000, yearly: 6_500_000 }),
  testSeries(200, { overdueCount: 1, problem: 'no_payee' }),
  testSeries(202, { name: 'Hosting', kind: 'subscription', amount: -1200, currency: 'USD' }),
  testSeries(203, { name: 'Old gym', ended: true, endDate: '2025-12-31' }),
];
/** Open ones, then paid ones, around today. */
const everyOccurrence = (on = today()) => [
  testOccurrence(210, addDays(on, -3), { overdue: true }),
  testOccurrence(211, on, pay),
  testOccurrence(212, addDays(on, 1), hosting),
  testOccurrence(213, addDays(on, 28)),
  testOccurrence(214, addDays(on, -32), {
    amount: -119_000,
    expected: -120_000,
    transaction: {
      ...{ id: testId(300), date: addDays(on, -30), amount: -119_000, accountId: testId(1) },
    },
  }),
];

interface Records {
  series: Series[];
  occurrences: Occurrence[];
  detected: DetectedSeries[];
}

/** `answer` is for changes, and for what else a test asks for. */
function open(
  path = '/recurring',
  { series = everySeries(), occurrences = everyOccurrence(), detected = [] }: Partial<Records> = {},
  answer: (request: SentRequest) => object | null | Promise<object | null> = () => null,
  router = createAppRouter(createMemoryHistory({ initialEntries: [path] })),
) {
  const list: RecurringList = {
    today: today(),
    series,
    totals: [
      { currency: 'CAD', month: { ...zero, bill: -120_000 }, year: { ...zero, income: 6_500_000 } },
      { currency: 'USD', month: zero, year: { ...zero, subscription: -14_400 } },
    ],
  };
  const sent = stubServer((request) => {
    const { pathname, searchParams } = new URL(request.path, 'http://localhost');
    if (pathname === '/api/reference') return testReference;
    if (request.method === 'GET' && pathname === '/api/recurring') return list;
    if (request.method === 'GET' && pathname === '/api/recurring/occurrences') {
      const status = searchParams.get('status');
      const to = searchParams.get('to') ?? '9999';
      const inRange = occurrences.filter(
        (each) => (!status || each.status === status) && each.dueDate <= to,
      );
      return { horizon: '9999-12-31', occurrences: inRange };
    }
    if (request.method === 'GET' && pathname === '/api/recurring/detected') return { detected };
    return answer(request);
  });
  render(<App router={router} />);
  const changes = () => sent.filter(({ method }) => method !== 'GET');
  const countOf = (start: string) => sent.filter(({ path }) => path.startsWith(start)).length;
  /** How often the dates were asked for. */
  return { sent, changes, reads: () => countOf('/api/recurring/occurrences?') };
}
/** An answer to give later. */
function later() {
  let answer = (_: object | null) => {};
  const promise = new Promise<object | null>((resolve) => {
    answer = resolve;
  });
  return { promise, answer: (value: object | null) => answer(value) };
}

const lines = () =>
  within(screen.getByRole('grid'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);
const ready = () => screen.findByRole('grid');
const press = async (name: RegExp | string) =>
  fireEvent.click(await screen.findByRole('button', { name }));
async function act(menu: RegExp, item: string) {
  await press(menu);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

// The first and last day of a month, and a leap day.
it.each(['2026-03-01', '2027-01-31', '2028-02-29'])(
  'groups what is overdue, comes up and was paid, on %s',
  async (on) => {
    setNow(on);
    open();
    await ready();
    const day = (days: number) => formatDate(addDays(on, days));
    expect(lines()).toEqual([
      'Overdue',
      `${day(-3)}3 days lateRentEveryday-$1,200.00 Mark paid`,
      'Income$2,500.00',
      `${day(0)}todayPayEveryday$2,500.00 Mark paid`,
      'Bills-$1,200.00',
      `${day(28)}in 28 daysRentEveryday-$1,200.00 Mark paid`,
      'Subscriptions-US$12.00',
      `${day(1)}tomorrowHostingTravel card-US$12.00 Mark paid`,
      'Paid in the last 30 days',
      `${day(-32)}paid ${day(-30)}RentEveryday-$1,190.00expected -$1,200.00`,
    ]);
    const usd = screen.getByRole('table', { name: 'Totals in USD' });
    expect(within(usd).getAllByRole('row')[1]?.textContent).toBe('SubscriptionsUS$0.00-US$144.00');
  },
  30_000,
);

it('reads what is open and paid in one answer, so no date is ever in two sections', async () => {
  const { sent } = open();
  await ready();
  const asked = sent.filter(({ path }) => path.startsWith('/api/recurring/occurrences'));
  expect(asked.map(({ path }) => path)).toEqual([
    '/api/recurring/occurrences?settledFrom=2026-02-07&to=2026-04-08',
  ]);
});

it('lists every series by kind, with what is wrong and what has ended', async () => {
  open();
  await ready();
  fireEvent.click(screen.getByRole('radio', { name: 'All series' }));
  await screen.findByText('Old gym');
  const words = 'Every month on the 1st';
  expect(lines()).toEqual([
    'Income',
    `Pay${words}None open$2,500.00$65,000.00`,
    'Bills',
    `Rent1 overdueNo payee${words}None open-$1,200.00-$14,400.00`,
    'Subscriptions',
    `Hosting${words}None open-US$12.00-US$14,400.00`,
    'Ended',
    `Old gym${words}Ended Dec 31, 2025-$1,200.00-$14,400.00`,
  ]);
});

it.each(['', '?view=series'])('scrolls by itself only when it is long (%s)', async (search) => {
  const many = (count: number) => ({
    series: Array.from({ length: count }, (_, i) => testSeries(400 + i)),
    occurrences: Array.from({ length: count }, (_, i) => testOccurrence(400 + i, today())),
  });
  const box = async () => (await ready()).parentElement?.className;
  open(`/recurring${search}`, many(100));
  expect(await box()).toContain('max-h-none');
  cleanup();
  open(`/recurring${search}`, many(101));
  expect(await box()).not.toContain('max-h-none');
});

describe('one date', () => {
  it('is paid today by the server, whatever day it is in the browser', async () => {
    browserAhead();
    open('/recurring', { occurrences: [testOccurrence(210, '2026-05-02')] });
    await press('Mark Rent as paid, May 2, 2026');
    const dialog = await screen.findByRole('dialog', { name: 'Mark Rent as paid' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Date').value).toBe('2026-04-30');
  });

  it.each(['as it asks', 'as it reads the answer'])(
    'deletes nothing in the records that a restore brings while it is undone, %s',
    async (moment) => {
      const [late] = everyOccurrence();
      const linked = { transferId: testId(900), lines: [], isRejected: false };
      const undo = { addedIds: [testId(302)], linked };
      let restore = () => {};
      open('/recurring', {}, ({ path }) => {
        if (path.endsWith('/pay')) return { ...late, status: 'paid', transaction: null, undo };
        if (path === '/api/transfers/undo') restore();
        return null;
      });
      await ready();
      const server = await withRestore();
      if (moment === 'as it asks') restore = server.restore;
      else server.restoreWhileReading('/api/transfers/undo');
      await press('Mark Rent as paid, Mar 6, 2026');
      const dialog = await screen.findByRole('dialog', { name: 'Mark Rent as paid' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as paid' }));
      await press('Undo');
      await screen.findByText(/^Other records were restored/);
      expect(server.changed).toEqual([]);
    },
  );

  it('is marked as paid on the day it was due, and that can be undone', async () => {
    const [late] = everyOccurrence();
    const transaction = {
      ...{ id: testId(301), date: '2026-03-06', amount: -120_000, accountId: testId(1) },
    };
    const linked = { transferId: testId(900), lines: [], isRejected: false };
    const undo = { addedIds: [testId(302)], linked };
    const { changes } = open('/recurring', {}, ({ path }) =>
      path.endsWith('/pay') ? { ...late, status: 'paid', transaction, undo } : null,
    );
    await ready();
    await press('Mark Rent as paid, Mar 6, 2026');
    const dialog = await screen.findByRole('dialog', { name: 'Mark Rent as paid' });
    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '1210' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as paid' }));
    await screen.findByText('Rent is marked as paid');
    await press('Undo');
    await waitFor(() => expect(changes()).toHaveLength(3));
    expect(changes()).toEqual([
      {
        method: 'POST',
        path: `/api/recurring/occurrences/${testId(210)}/pay`,
        body: { date: '2026-03-06', amount: -121_000 },
      },
      { method: 'POST', path: '/api/transfers/undo', body: linked },
      {
        method: 'POST',
        path: '/api/transactions/bulk/delete',
        body: { target: { kind: 'rows', ids: [testId(301), testId(302)] } },
      },
    ]);
  });

  it('is dismissed at once, says so, and tells when that fails', async () => {
    let isRefused = false;
    const { changes } = open('/recurring', {}, () =>
      isRefused ? refusal(409, 'is_paid', 'This one is paid') : testOccurrence(211, today(), pay),
    );
    await ready();
    await act(/^Actions for Pay/, 'Dismiss');
    await screen.findByText('Pay is dismissed for this date');
    await press('Undo');
    await waitFor(() =>
      expect(changes().map(({ path }) => path.split('/').at(-1))).toEqual(['dismiss', 'restore']),
    );
    isRefused = true;
    await act(/^Actions for Pay/, 'Dismiss');
    await screen.findByText('This one is paid');
  });

  it('is changed alone, and sends only that', async () => {
    const { changes } = open('/recurring', {}, () => testOccurrence(213, '2026-04-07'));
    await ready();
    await act(/^Actions for Rent, Apr 6/, 'Change this date only…');
    const due = await screen.findByLabelText('Due');
    fireEvent.change(due, { target: { value: '2026-04-07' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Rent is changed for this date only');
    expect(changes().map(({ method, body }) => [method, body])).toEqual([
      ['PATCH', { dueDate: '2026-04-07' }],
    ]);
  });

  it('is linked to one of the transactions that could pay it', async () => {
    const payment = {
      ...{ id: testId(310), date: '2026-04-05', amount: -118_000, accountId: testId(1) },
      name: 'Harbour Bakery',
    };
    const { changes } = open('/recurring', {}, ({ method }) =>
      method === 'GET' ? [payment] : testOccurrence(213, '2026-04-06'),
    );
    await ready();
    await act(/^Actions for Rent, Apr 6/, 'Link a transaction…');
    const link = await screen.findByRole<HTMLButtonElement>('button', { name: 'Link' });
    expect(link.disabled).toBe(true);
    const choice = { name: 'Harbour Bakery, Apr 5, 2026 Everyday -$1,180.00' };
    fireEvent.click(await screen.findByRole('radio', choice));
    fireEvent.click(link);
    await screen.findByText('The transaction is linked to Rent');
    expect(changes()[0]?.body).toEqual({ transactionId: testId(310) });
  });

  it('is linked to nothing that was chosen before the search changed', async () => {
    const payment = {
      ...{ id: testId(310), date: '2026-04-05', amount: -118_000, accountId: testId(1) },
      name: 'Harbour Bakery',
    };
    const search = later();
    const { changes } = open('/recurring', {}, ({ method, path }) => {
      if (method !== 'GET') return testOccurrence(213, '2026-04-06');
      return path.includes('text=') ? search.promise : [payment];
    });
    await ready();
    await act(/^Actions for Rent, Apr 6/, 'Link a transaction…');
    fireEvent.click(await screen.findByRole('radio', { name: /^Harbour Bakery/ }));
    const link = screen.getByRole<HTMLButtonElement>('button', { name: 'Link' });
    expect(link.disabled).toBe(false);

    const field = screen.getByRole<HTMLInputElement>('searchbox');
    fireEvent.change(field, { target: { value: 'loft' } });
    expect(link.disabled).toBe(true);
    fireEvent.submit(field.form as HTMLFormElement);
    // Also when the new search finds it again.
    search.answer([payment, { ...payment, id: testId(311), name: 'Loft' }]);
    await screen.findByRole('radio', { name: /^Loft/ });
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    expect(changes()).toEqual([]);
  });
});

describe('a change that the server refuses', () => {
  const refuse = ({ method }: SentRequest) =>
    method === 'GET' ? [payment] : refusal(409, 'is_paid', 'This one is paid');
  const payment = {
    ...{ id: testId(310), date: '2026-04-05', amount: -118_000, accountId: testId(1) },
    name: 'Harbour Bakery',
  };
  const inDialog = async (name: string) =>
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }));

  it.each([
    ['paying', () => press('Mark Rent as paid, Mar 6, 2026'), 'Mark as paid'],
    [
      'linking',
      async () => {
        await act(/^Actions for Rent, Apr 6/, 'Link a transaction…');
        fireEvent.click(await screen.findByRole('radio', { name: /^Harbour Bakery/ }));
      },
      'Link',
    ],
    [
      'changing one date',
      async () => {
        await act(/^Actions for Rent, Apr 6/, 'Change this date only…');
        fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'New' } });
      },
      'Save',
    ],
  ])('shows why in the dialog and what is true on the page: %s', async (_, fill, button) => {
    const { changes, reads } = open('/recurring', {}, refuse);
    await ready();
    expect(reads()).toBe(1);
    await fill();
    await inDialog(button);
    expect((await screen.findByRole('alert')).textContent).toBe('This one is paid');
    expect(changes()).toHaveLength(1);
    await waitFor(() => expect(reads()).toBe(2));
  });

  const notes = async () =>
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'New' } });
  it.each([
    ['Rent is not marked as paid', () => press('Mark Rent as paid, Mar 6, 2026'), 'Mark as paid'],
    [
      'The transaction is not linked to Rent',
      async () => {
        await act(/^Actions for Rent, Apr 6/, 'Link a transaction…');
        fireEvent.click(await screen.findByRole('radio', { name: /^Harbour Bakery/ }));
      },
      'Link',
    ],
    [
      'Rent is not changed',
      async () => {
        await act(/^Actions for Rent, Apr 6/, 'Change this date only…');
        await notes();
      },
      'Save',
    ],
    [
      'Rent is not changed',
      async () => {
        await press('Edit');
        await notes();
      },
      'Save',
      `/recurring/${testId(200)}`,
    ],
  ])(
    'says "%s" to an owner who has left the page',
    async (message, fill, button, path = '/recurring') => {
      const { promise, answer } = later();
      const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
      const { changes } = open(
        path,
        {},
        ({ method }) => (method === 'GET' ? [payment] : promise),
        router,
      );
      await ready();
      await fill();
      await inDialog(button);
      await waitFor(() => expect(changes()).toHaveLength(1));
      router.history.push('/goals');
      await screen.findByRole('heading', { name: 'Goals' });
      answer(refusal(409, 'is_paid', 'This one is paid'));
      await screen.findByText(`${message}. This one is paid`);
    },
  );

  it('does the same for a series', async () => {
    const { reads } = open(`/recurring/${testId(200)}`, {}, refuse);
    await ready();
    await press('Edit');
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'New' } });
    await inDialog('Save');
    await screen.findByText('This one is paid');
    await waitFor(() => expect(reads()).toBe(2));
  });

  it.each([
    ['End series…', 'End series'],
    ['Delete…', 'Delete series'],
  ])('says so when the question is gone: %s', async (item, button) => {
    const { reads } = open(`/recurring/${testId(200)}`, {}, refuse);
    await ready();
    await act(/^Actions for Rent$/, item);
    await press(button);
    await screen.findByText('This one is paid');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.getByRole('heading', { name: 'Rent' })).toBeTruthy();
  });
});

describe('while an answer is on its way', () => {
  it('does nothing twice to one date', async () => {
    const { promise, answer } = later();
    const { changes } = open('/recurring', {}, () => promise);
    await ready();
    await act(/^Actions for Pay/, 'Dismiss');
    await act(/^Actions for Pay/, 'Dismiss');
    answer(testOccurrence(211, today(), pay));
    await screen.findByText('Pay is dismissed for this date');
    expect(changes()).toHaveLength(1);
  });

  it('closes the dialog once it is done, and not when the lists are here again', async () => {
    const { promise } = later();
    let isPaid = false;
    open('/recurring', {}, () => {
      isPaid = true;
      return { ...testOccurrence(210, '2026-03-06'), undo: { addedIds: [], linked: null } };
    });
    await ready();
    const { fetch } = globalThis;
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) =>
      isPaid && (init.method ?? 'GET') === 'GET' ? promise : fetch(input, init),
    );
    await press('Mark Rent as paid, Mar 6, 2026');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as paid' }));
    await screen.findByText('Rent is marked as paid');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not open a transaction over a form that was opened since', async () => {
    const { promise, answer } = later();
    const { sent } = open('/recurring', {}, () => promise);
    await ready();
    await act(/^Actions for Rent, Feb 5/, 'Open the transaction…');
    await act(/^Actions for Rent, Apr 6/, 'Change this date only…');
    const notes = await screen.findByLabelText<HTMLInputElement>('Notes');
    fireEvent.change(notes, { target: { value: 'Half of it' } });
    answer(testRow(300));
    await waitFor(() => expect(sent.at(-1)?.path).toBe(`/api/transactions/${testId(300)}`));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog', { name: 'Edit transaction' })).toBeNull();
    expect(notes.value).toBe('Half of it');
  });

  it('opens a transaction although a dialog still fades out', async () => {
    open('/recurring', {}, () => testRow(300));
    await ready();
    render(<div role="dialog" data-closed="" />);
    await act(/^Actions for Rent, Feb 5/, 'Open the transaction…');
    expect(await screen.findByRole('dialog', { name: 'Edit transaction' })).toBeTruthy();
  });

  it('does not say that nothing is due in days it has not asked about yet', async () => {
    const { promise } = later();
    open('/recurring', { occurrences: [] });
    await screen.findByText('Nothing is due in the next 30 days');
    vi.stubGlobal('fetch', () => promise);
    fireEvent.click(screen.getByRole('radio', { name: '60 days' }));
    await waitFor(() => expect(screen.queryByText(/^Nothing is due/)).toBeNull());
  });
});

it('shows nothing again that was dismissed while a first answer was on its way', async () => {
  const { promise, answer } = later();
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/recurring'] }));
  open('/recurring', {}, () => testOccurrence(210, '2026-03-06'), router);
  await ready();
  const { fetch } = globalThis;
  const old = { horizon: '9999-12-31', occurrences: everyOccurrence() };
  const reads: string[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    if (!input.includes('/occurrences?')) return fetch(input, init);
    reads.push(input);
    if (reads.length === 1) return Response.json(await promise);
    return Response.json({ ...old, occurrences: old.occurrences.slice(1) });
  });
  fireEvent.click(screen.getByRole('radio', { name: '60 days' }));
  await waitFor(() => expect(reads).toHaveLength(1));
  await act(/^Actions for Rent, Mar 6/, 'Dismiss');
  await screen.findByText('Rent is dismissed for this date');
  answer(old);
  await waitFor(() => expect(lines()[0]).not.toBe('Overdue'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lines()[0]).not.toBe('Overdue');
});

it('says that a date is dismissed when nothing is due on it without its payment', async () => {
  open('/recurring', {}, () => testOccurrence(214, '2026-02-05', { status: 'dismissed' }));
  await ready();
  await act(/^Actions for Rent, Feb 5/, 'Unlink the transaction');
  await screen.findByText(
    'The transaction is no longer linked to Rent, and this date is dismissed',
  );
});

it('undoes a link of the transaction that was linked, and of no other', async () => {
  const { changes } = open('/recurring', {}, ({ method }) =>
    method === 'GET'
      ? [{ id: testId(310), date: '2026-04-05', amount: -1, accountId: testId(1), name: 'Loft' }]
      : testOccurrence(213, '2026-04-06'),
  );
  await ready();
  await act(/^Actions for Rent, Apr 6/, 'Link a transaction…');
  fireEvent.click(await screen.findByRole('radio', { name: /^Loft/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  await screen.findByText('The transaction is linked to Rent');
  await press('Undo');
  await waitFor(() => expect(changes()).toHaveLength(2));
  expect(changes()[1]?.path).toBe(
    `/api/recurring/occurrences/${testId(213)}/unlink?transactionId=${testId(310)}`,
  );
});

describe('one series', () => {
  const path = `/recurring/${testId(200)}`;

  it('leaves whoever went on while it was deleted where they are', async () => {
    const { promise, answer } = later();
    const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
    open(path, {}, ({ method }) => (method === 'DELETE' ? promise : null), router);
    await ready();
    await act(/^Actions for Rent$/, 'Delete…');
    await press('Delete series');
    router.history.push('/goals');
    await screen.findByRole('heading', { name: 'Goals' });
    answer(null);
    await screen.findByText('Rent is deleted');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(router.latestLocation.pathname).toBe('/goals');
  });

  it('is gone at once for whoever goes back to it', async () => {
    const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
    let isDeleted = false;
    const never = new Promise<Response>(() => {});
    open(path, {}, () => null, router);
    await ready();
    const { fetch } = globalThis;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      if (isDeleted) return never;
      if (init.method === 'DELETE') isDeleted = true;
      return fetch(input, init);
    });
    await act(/^Actions for Rent$/, 'Delete…');
    await press('Delete series');
    await screen.findByRole('heading', { name: 'Recurring' });
    router.history.back();
    router.history.push(path);
    await screen.findByText('No such series');
  });

  it('is gone when the server says so, whatever the list still has', async () => {
    let isDeleted = false;
    open(path);
    await ready();
    cleanup();
    const { fetch } = globalThis;
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) =>
      isDeleted && input.includes('/occurrences?')
        ? Promise.resolve(refusal(404, 'not_found', 'No such recurring series'))
        : fetch(input, init),
    );
    isDeleted = true;
    render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
    await screen.findByText('No such series');
  });

  it('shows what it is, what is wrong with it, and all of its dates', async () => {
    const own = everyOccurrence().filter(({ seriesId }) => seriesId === testId(200));
    const dismissed = testOccurrence(215, '2026-01-06', { status: 'dismissed' });
    open(path, { occurrences: [...own, dismissed] });
    await ready();
    expect(screen.getByRole('heading', { name: 'Rent' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/^Its payee was deleted/);
    expect(lines().map((line) => line?.slice(0, 12))).toEqual([
      ...['Overdue', 'Mar 6, 20263', 'Coming up', 'Apr 6, 2026i'],
      ...['Paid', 'Feb 5, 2026p', 'Dismissed', 'Jan 6, 2026d'],
    ]);
  });

  it.each([
    { of: 'one with a name', categoryId: testId(11), text: 'Groceries' },
    { of: 'none', categoryId: null, text: 'Uncategorised' },
    { of: 'one whose name is not known', categoryId: testId(19), text: '' },
  ])('shows its category: $of', async ({ categoryId, text }) => {
    open(path, { series: [testSeries(200, { categoryId })] });
    await ready();
    const shown = () => screen.getByText('Category').nextElementSibling?.textContent;
    await waitFor(() => expect(shown()).toBe(text));
  });

  it('says that nothing is due because its account is closed', async () => {
    const closed = testSeries(200, { problem: 'account_closed', overdueCount: 1, yearly: 0 });
    const [late] = everyOccurrence();
    const records = { series: [closed], occurrences: late ? [late] : [] };
    open(path, records);
    await ready();
    expect(screen.getByRole('alert').textContent).toMatch(
      /^An account it uses is closed, so nothing is due any more/,
    );
    expect(screen.getByText('Next date').nextElementSibling?.textContent).toBe('None open');
    cleanup();
    open('/recurring?view=series', records);
    await ready();
    expect(lines()[1]).toContain('Account closed');
    expect(lines()[1]).toContain('None open');
  });

  it.each([
    [{ afterEnd: true }, /the series ends before this date$/],
    [{ accountClosed: true }, /an account of the series is closed$/],
  ])('says why a date cannot be restored: %o', async (why, reason) => {
    const over = { status: 'dismissed', ...why } as const;
    const { changes } = open(path, { occurrences: [testOccurrence(215, '2026-05-06', over)] });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /^Actions for Rent, May 6/ }));
    const item = await screen.findByRole('menuitem', { name: /^Restore/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toMatch(reason);
    fireEvent.click(item);
    expect(changes()).toEqual([]);
  });

  it('is not ended but dismissed when it falls due once', async () => {
    open(path, { series: [testSeries(200, { schedule: { every: 'once' } })] });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /^Actions for Rent$/ }));
    await screen.findByRole('menuitem', { name: 'Delete…' });
    expect(screen.queryByRole('menuitem', { name: 'End series…' })).toBeNull();
    expect(screen.queryByText('Never')).toBeNull();
  });

  it('is shown when its schedule cannot be read', async () => {
    const damaged = testSeries(200, {
      ...{ schedule: null, startDate: 'x', endDate: 'y', problem: 'schedule_unreadable' },
    });
    open(path, { series: [damaged] });
    await ready();
    expect(screen.getByText('Its schedule cannot be read')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/enter the schedule again/);
    expect(screen.getAllByText('Cannot be read')).toHaveLength(2);
    cleanup();
    open('/recurring?view=series', { series: [damaged] });
    await ready();
    expect(lines().join()).toMatch(/Rent.*No scheduleIts schedule cannot be read/);
  });

  it('is deleted after asking, and leaves its page', async () => {
    const { changes } = open(path);
    await ready();
    await act(/^Actions for Rent$/, 'Delete…');
    await press('Delete series');
    await screen.findByRole('heading', { name: 'Recurring' });
    expect(changes()).toEqual([
      { method: 'DELETE', path: `/api/recurring/${testId(200)}`, body: null },
    ]);
  });

  it('says when it is not there', async () => {
    open(`/recurring/${testId(999)}`);
    await screen.findByText('No such series');
  });
});

describe('what was found', () => {
  const music = testDetected();
  const heating = testDetected({
    ...{ key: 'heating', payeeName: 'Toasty Badger', kind: 'bill', amount: -9800 },
    ...{ matchMode: 'any', categoryId: null },
  });
  const path = '/recurring?view=found';

  it('has a view of its own, once there is something', async () => {
    open('/recurring');
    await ready();
    expect(screen.queryByRole('radio', { name: /^Found/ })).toBeNull();
    cleanup();
    open('/recurring', { detected: [heating, music] });
    await ready();
    fireEvent.click(await screen.findByRole('radio', { name: 'Found (2)' }));
    await screen.findByText('Toasty Badger');
    const seen = 'Every month on the 11th8 times, last on Feb 11, 2026Mar 11, 2026';
    expect(lines()).toEqual([
      'Bills',
      `Toasty BadgerEveryday${seen}-$98.00usually, it varies Add`,
      'Subscriptions',
      `Humming WalnutEveryday${seen}-$11.99 Add`,
    ]);
  });

  it('is added from a form that is filled in', async () => {
    const { changes } = open(path, { detected: [music] }, () => testSeries(205));
    await ready();
    await press('Add Humming Walnut as a series');
    const form = await screen.findByRole('dialog', { name: 'Add something that repeats' });
    expect(within(form).getByRole('status').textContent).toMatch(/^Every month on the 11th/);
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toMatchObject({
      ...{ method: 'POST', path: '/api/recurring' },
      body: {
        ...{ payeeName: 'Humming Walnut', kind: 'subscription', amount: -1199 },
        ...{ accountId: testId(1), categoryId: testId(10), matchMode: 'auto' },
        ...{ schedule: music.schedule, startDate: '2025-07-11', endDate: null },
      },
    });
  });

  it('starts left out of the plan when its payments are, and the form says so', async () => {
    const { changes } = open(path, { detected: [{ ...music, excludeFromPlan: true }] }, () =>
      testSeries(205),
    );
    await ready();
    await press('Add Humming Walnut as a series');
    const form = await screen.findByRole('dialog', { name: 'Add something that repeats' });
    expect(within(form).getByText(/so this starts left out too/)).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
  });

  it('is dismissed with a key, and that can be undone', async () => {
    const { changes } = open(path, { detected: [music] });
    const grid = await ready();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: 'd' });
    // The row is there until the list is loaded again, and can be pressed.
    fireEvent.keyDown(grid, { key: 'd' });
    await screen.findByText('Humming Walnut is not proposed again');
    await press('Undo');
    await waitFor(() => expect(changes()).toHaveLength(2));
    const body = { key: music.key };
    expect(changes()).toEqual([
      { method: 'POST', path: '/api/recurring/detected/dismiss', body },
      { method: 'POST', path: '/api/recurring/detected/restore', body },
    ]);
  });

  it('is offered when there is no series yet, and says when there is nothing', async () => {
    open('/recurring', { series: [], occurrences: [], detected: [music] });
    await press('See what was found');
    await screen.findByText('Humming Walnut');
    cleanup();
    open(path);
    await screen.findByText('Nothing else seems to repeat');
  });
});

describe('without records', () => {
  it('starts with the form', async () => {
    open('/recurring', { series: [], occurrences: [] });
    await screen.findByText('Nothing repeats yet');
    await press('Add recurring');
    await screen.findByRole('dialog', { name: 'Add something that repeats' });
  });

  it('says when nothing is due, and looks further', async () => {
    open('/recurring', { occurrences: [testOccurrence(210, addDays(today(), 50))] });
    await screen.findByText('Nothing is due in the next 30 days');
    fireEvent.click(screen.getByRole('radio', { name: '60 days' }));
    await ready();
    expect(lines()).toHaveLength(2);
  });

  it('offers to try again when it cannot load', async () => {
    stubServer(({ path }) =>
      path.startsWith('/api/reference') ? testReference : refusal(400, 'x', 'It broke'),
    );
    render(
      <App router={createAppRouter(createMemoryHistory({ initialEntries: ['/recurring'] }))} />,
    );
    await screen.findByText('What repeats could not load');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
