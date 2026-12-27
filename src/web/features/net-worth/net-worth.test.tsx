import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { addDays } from '@/shared/dates';
import {
  buildNetWorth,
  type HeldAccount,
  type NetWorthRange,
  netWorthQuery,
} from '@/shared/net-worth';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import {
  refusal,
  type SentRequest,
  stubServer,
  testAccount,
} from '@/web/features/accounts/testing';
import { createQueryClient } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { testId, testReference } from '@/web/lib/testing';
import { learnToday } from '@/web/lib/today';
import { createAppRouter } from '@/web/router';
import { anyAmount, loadCard } from '../overview/testing';
import { NetWorthCard } from './net-worth-card';

const on = '2026-05-17';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 4, 17, 12), toFake: ['Date'] });
  // happy-dom does no layout, and the table draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(2000);
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** An account that held `before` from `since` on, and holds `now` from 10 May 2026. */
const held = (
  number: number,
  name: string,
  [before, now]: [number, number],
  { since = '2024-01-01', ...rest }: Partial<HeldAccount> = {},
): HeldAccount => ({
  id: testId(number),
  name,
  type: 'chequing',
  kind: 'cash',
  institution: null,
  currency: 'CAD',
  hidden: false,
  counted: true,
  firstDay: since,
  since,
  closedOn: null,
  on: (day) => (since === null || day < since ? null : day < '2026-05-10' ? before : now),
  ...rest,
});
const card = { kind: 'credit', type: 'credit_card' } as const;
const household = [
  held(1, 'Everyday', [1000_00, 1200_00], { institution: 'Copper Loon Bank' }),
  held(2, 'Savings', [500_00, 500_00], { type: 'savings' }),
  held(3, 'Card', [-300_00, -250_00], card),
  held(4, 'Dollars', [70_00, 77_00], { currency: 'USD' }),
];

/** Answers as the server does, from these accounts, and keeps what is counted. */
function serve(accounts: HeldAccount[], before?: (request: SentRequest) => unknown) {
  let current = accounts;
  return stubServer(async (request) => {
    const early = await before?.(request);
    if (early instanceof Response) return early;
    const url = new URL(request.path, 'http://localhost');
    if (url.pathname === '/api/reference') return testReference;
    if (url.pathname === '/api/net-worth') {
      const { range } = netWorthQuery.parse(Object.fromEntries(url.searchParams));
      return buildNetWorth(current, range, on);
    }
    const id = url.pathname.split('/').at(-1);
    const { excludeFromNetWorth } = request.body as { excludeFromNetWorth: boolean };
    current = current.map((account) =>
      account.id === id ? { ...account, counted: !excludeFromNetWorth } : account,
    );
    return testAccount(Number(id?.slice(-2)), 'Saved', { excludeFromNetWorth });
  });
}

function open(search = '', isHidden = false) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [`/net-worth${search}`] }));
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return { search: () => router.state.location.search };
}

const section = (name = 'Canadian dollars') => screen.findByRole('region', { name });
/** A figure at the top with its change, for example "$100.00 Up $5.00". */
const figure = async (label: string | RegExp, currency?: string) =>
  (await within(await section(currency)).findByText(label, { selector: 'dt' })).nextSibling
    ?.textContent;
const row = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement;
const cells = (name: string) =>
  within(row(name))
    .getAllByRole('cell')
    .slice(1, 4)
    .map((cell) => cell.textContent);
const counts = (name: string) => screen.getByRole('switch', { name: `Count ${name} in net worth` });
const isOn = (name: string) => counts(name).getAttribute('aria-checked');

it('shows what is held less what is owed, for each currency', async () => {
  serve(household);
  open();
  expect(await figure('Net worth today, CAD')).toBe(
    '$1,450.00Up $250.00 (20.8%) since May 17, 2025',
  );
  expect(await figure('Assets')).toBe('$1,700.00Up $200.00 (13.3%)');
  expect(await figure('Debts'), 'as a positive amount').toBe('$250.00Down $50.00 (16.7%)');
  expect(await figure('Net worth today, USD', 'US dollars')).toMatch(/^US\$77\.00Up US\$7\.00/);

  expect(cells('Everyday')).toEqual(['$1,000.00', '$1,200.00', 'Up $200.00 (20.0%)']);
  expect(cells('Card')).toEqual(['$300.00', '$250.00', 'Down $50.00 (16.7%)']);
  const cad = within(await section());
  expect(cad.getByRole('columnheader', { name: 'May 17, 2025' })).toBeTruthy();
  expect(cad.getByText('3 of 3 accounts count')).toBeTruthy();
  expect(cad.getByText('Net worth', { selector: 'td *, td' }).closest('tr')?.textContent).toBe(
    'Net worth$1,200.00$1,450.00Up $250.00 (20.8%)',
  );
  expect(cad.queryByText(/begin/), 'nothing to explain').toBeNull();
});

it('draws the net, or what is held beside what is owed', async () => {
  serve(household);
  const page = open('?range=1m');
  const net = await screen.findByRole('figure', { name: 'Net worth over time, CAD' });
  const drawn = (chart: HTMLElement) =>
    within(chart)
      .getAllByRole('row')
      .map((line) => line.textContent);
  expect(drawn(net)).toHaveLength(32);
  expect(drawn(net).slice(0, 2)).toEqual(['PeriodNet worth', 'Apr 17, 2026$1,200.00']);
  expect(drawn(net).at(-1)).toBe('May 17, 2026$1,450.00');

  fireEvent.click(screen.getByRole('radio', { name: 'Assets and debts' }));
  const sides = await screen.findByRole('figure', { name: 'Assets and debts over time, CAD' });
  expect(drawn(sides)[0]).toBe('PeriodAssetsDebts');
  expect(drawn(sides).at(-1)).toBe('May 17, 2026$1,700.00$250.00');
  expect(page.search()).toEqual({ range: '1m', chart: 'sides' });
});

it('asks for the range that is chosen, and keeps it in the URL', async () => {
  const sent = serve(household);
  const page = open('?range=2y&chart=pie');
  await section();
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  for (const [name, range] of [
    ['Year to date', 'ytd'],
    ['All records', 'all'],
    ['Past year', undefined],
  ] as const) {
    fireEvent.click(screen.getByRole('radio', { name }));
    await waitFor(() => expect(page.search().range).toBe(range));
  }
  const asked = sent.filter(({ path }) => path.startsWith('/api/net-worth'));
  const ranges = asked.map(({ path }) => path.split('=')[1] as NetWorthRange);
  expect([...new Set(ranges)]).toEqual(['1y', 'ytd', 'all']);
  expect(scrollTo, 'the page stays where it is').not.toHaveBeenCalled();
});

it('leaves an account out and counts it again, with the switch or with C in its row', async () => {
  const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let asked = 0;
  const sent = serve(household, ({ method }) => {
    if (method !== 'PATCH') return;
    asked += 1;
    return answers[asked - 1]?.promise;
  });
  open();
  await section();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  fireEvent.click(counts('Savings'));
  await waitFor(() => expect(isOn('Savings'), 'before the answer').toBe('false'));
  // The keys go on from the row that was pressed.
  const table = screen.getByRole('grid', { name: 'Accounts in net worth, CAD' });
  expect(document.activeElement).toBe(table);
  expect(focus.mock.lastCall, 'and nothing scrolls').toEqual([{ preventScroll: true }]);
  fireEvent.click(counts('Savings'));
  answers[0]?.resolve();
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/));
  expect(isOn('Savings')).toBe('false');
  expect(cells('Savings').slice(0, 2), 'still says what it holds').toEqual(['$500.00', '$500.00']);
  expect(screen.getByText('2 of 3 accounts count')).toBeTruthy();

  expect(
    document.getElementById(table.getAttribute('aria-describedby') ?? '')?.textContent,
  ).toMatch(/C counts the account/);
  fireEvent.keyDown(table, { key: 'c' });
  await waitFor(() => expect(isOn('Savings')).toBe('true'));
  answers[1]?.resolve();
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$1,450\.00/));
  expect(document.activeElement).toBe(table);
  expect(sent.filter(({ method }) => method === 'PATCH')).toMatchObject([
    { path: `/api/accounts/${testId(2)}`, body: { excludeFromNetWorth: true } },
    { path: `/api/accounts/${testId(2)}`, body: { excludeFromNetWorth: false } },
  ]);
});

it('puts the switch back when the change is refused', async () => {
  serve(household, ({ method }) =>
    method === 'PATCH' ? refusal(422, 'refused', 'Not now') : undefined,
  );
  open();
  await section();
  fireEvent.click(counts('Card'));
  expect(await screen.findByText('Not now')).toBeTruthy();
  expect(isOn('Card')).toBe('true');
});

it('has no percentages when records begin within the range, and says where', async () => {
  serve([
    held(1, 'Everyday', [10_00, 20_00], { since: '2026-03-01' }),
    held(2, 'Savings', [5_00, 5_00], { since: '2026-05-02' }),
    held(3, 'Old', [3_00, 3_00], { since: '2026-03-01', closedOn: '2026-05-01' }),
    held(5, 'New card', [0, 0], { ...card, since: null }),
    held(6, 'Left out', [7_00, 7_00], { since: '2026-04-20', counted: false }),
  ]);
  open('?range=5y');
  const cad = within(await section());
  expect(cad.getByText(/^Records begin on Mar 1, 2026, so this covers less/)).toBeTruthy();
  expect(cad.getByText(/begin during this range: Savings on May 2, 2026\. From/)).toBeTruthy();
  expect(
    cad.getByText('Without records of the whole range there are no percentages.'),
  ).toBeTruthy();
  expect(await figure(/^Net worth today/)).toBe('$25.00Up $12.00 since Mar 1, 2026');
  expect(await figure('Assets')).toBe('$25.00Up $12.00');
  expect(cells('Savings')).toEqual(['No records', '$5.00', 'Up $5.00']);
  expect(cells('Old')).toEqual(['$3.00', 'Closed', 'Down $3.00']);
  expect(row('Old').textContent).toMatch(/Closed on May 1, 2026/);
  expect(cells('New card')).toEqual(['No records', 'No records', '–']);
  expect((await section()).textContent).not.toContain('%');
});

it('tells records that are cut short from an account that is later than others', async () => {
  const early = held(1, 'Everyday', [10_00, 20_00]);
  const loan = held(2, 'Loan', [-900_00, -900_00], {
    ...{ kind: 'loan', type: 'mortgage', firstDay: '2025-09-30', since: '2025-10-01' },
    on: (day) => (day < '2025-09-30' ? null : -900_00),
  });
  serve([early, loan]);
  open();
  const text = async () => (await section()).textContent;
  expect(await text()).toContain('begin during this range: Loan on Oct 1, 2025.');
  expect(await text()).not.toMatch(/Records begin on|%/);
  expect(await figure('Debts')).toBe('$900.00Up $900.00');
  cleanup();

  serve([loan]);
  open();
  expect(await text()).toContain('Records begin on Oct 1, 2025, so this covers less');
  expect(await text()).not.toContain('during this range');
  cleanup();

  // One that does not count takes nothing away.
  serve([early, { ...loan, counted: false }]);
  open();
  expect(await figure('Assets')).toBe('$20.00Up $10.00 (100.0%)');
  expect(await text()).not.toMatch(/begin/);
});

/** Savings that were not on record a year ago, moved to another account and closed. */
const moved = [
  held(1, 'Everyday', [1000_00, 31_000_00]),
  held(2, 'Old Savings', [30_000_00, 0], { since: '2025-09-01', closedOn: '2026-05-10' }),
];

it('does not name an account that was closed on the day it was opened', async () => {
  const savings = held(2, 'Savings', [5_00, 5_00], { since: '2026-05-02' });
  serve([
    held(1, 'Everyday', [10_00, 20_00]),
    savings,
    held(3, 'Mistake', [9_00, 9_00], { since: '2026-05-01', closedOn: '2026-05-01' }),
  ]);
  open();
  const shown = (await section()).textContent;
  expect(shown).toContain('begin during this range: Savings on May 2, 2026.');
});

it('has no percentages either when an account that begins later was closed since', async () => {
  serve(moved);
  open();
  expect(await figure(/^Net worth today/)).toBe('$31,000.00Up $30,000.00 since May 17, 2025');
  expect(await figure('Assets')).toBe('$31,000.00Up $30,000.00');
  const shown = (await section()).textContent;
  expect(shown).toContain('begin during this range: Old Savings on Sep 1, 2025.');
  expect(shown).toContain('Without records of the whole range there are no percentages.');
  expect(shown).not.toContain('%');
});

it('says why there is nothing of accounts that were closed before the range', async () => {
  serve([
    ...household.slice(0, 3),
    held(4, 'Dollars', [7, 7], { currency: 'USD', closedOn: '2025-01-05' }),
  ]);
  open();
  const usd = await section('US dollars');
  expect(usd.textContent).toContain('These accounts were all closed before this range begins.');
  expect(within(usd).queryByRole('figure')).toBeNull();
});

it('adds up each side in its heading, and marks what is closed or hidden', async () => {
  serve([
    ...household.slice(0, 3),
    held(6, 'Jar', [4_00, 4_00], { hidden: true }),
    held(7, 'Old', [3_00, 3_00], { closedOn: '2026-05-01' }),
  ]);
  open();
  const cad = within(await section());
  const heading = (label: string) => cad.getByText(label, { selector: 'td *' }).parentElement;
  expect(heading('Assets')?.textContent).toBe('Assets$1,704.00');
  expect(heading('Debts')?.textContent).toBe('Debts$250.00');
  const badge = (name: string, text: string) =>
    within(row(name)).queryByText(text, { selector: '[data-slot=badge]' });
  expect([badge('Jar', 'Hidden'), badge('Jar', 'Closed')].map(Boolean)).toEqual([true, false]);
  expect([badge('Old', 'Hidden'), badge('Old', 'Closed')].map(Boolean)).toEqual([false, true]);
});

it('takes less debt for good news and fewer assets for bad, and says which way it went', async () => {
  serve([
    held(1, 'Everyday', [1000_00, 900_00]),
    held(3, 'Card', [-300_00, -250_00], card),
    held(8, 'Loan', [-10_00, -30_00], { ...card, type: 'line_of_credit' }),
    held(9, 'Left out', [5_00, 8_00], { counted: false }),
    held(4, 'Dollars', [0, 77_00], { currency: 'USD' }),
  ]);
  open();
  await section();
  const change = (name: string) => {
    const text = within(row(name)).getByText(/^(Up|Down)$/).parentElement;
    return [text?.textContent, /money-in|destructive/.exec(text?.className ?? '')?.[0]];
  };
  expect(change('Everyday')).toEqual(['Down $100.00', 'destructive']);
  expect(change('Card')).toEqual(['Down $50.00', 'money-in']);
  expect(change('Loan')).toEqual(['Up $20.00', 'destructive']);
  expect(change('Left out'), 'neither').toEqual(['Up $3.00', undefined]);
  // Money where there was none is not marked "new", as it is for spending.
  const usd = await section('US dollars');
  expect(usd.textContent).toContain('Up US$77.00 since');
  expect(usd.textContent).not.toContain('new');
});

it('keeps a switch as it was saved when the figures cannot be had again, and says so', async () => {
  let isDown = false;
  serve(household, ({ method, path }) => {
    if (method === 'PATCH') isDown = true;
    return isDown && path.startsWith('/api/net-worth') ? refusal(400, 'down', 'Down') : undefined;
  });
  open();
  await section();
  fireEvent.click(counts('Savings'));
  const alert = await screen.findByText(/^These figures could not be refreshed/);
  expect(isOn('Savings')).toBe('false');
  isDown = false;
  const again = within(alert).getByRole('button', { name: 'Try again' });
  act(() => again.focus());
  fireEvent.click(again);
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/));
  expect(document.activeElement, 'the button is gone').toBe(screen.getByRole('main'));
  expect(screen.queryByText(/^These figures could not be refreshed/)).toBeNull();
  expect(isOn('Savings')).toBe('false');
});

it('never shows the old switch in a range that was looked at before', async () => {
  let isSlow = false;
  serve(household, ({ method, path }) =>
    isSlow && method === 'GET' && path.endsWith('1m') ? new Promise(() => {}) : undefined,
  );
  open('?range=1m');
  await section();
  fireEvent.click(screen.getByRole('radio', { name: 'Past year' }));
  await screen.findAllByRole('columnheader', { name: 'May 17, 2025' });
  fireEvent.click(counts('Savings'));
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/));
  isSlow = true;
  fireEvent.click(screen.getByRole('radio', { name: 'Past month' }));
  await waitFor(() => expect(document.querySelector('[aria-busy=true][inert]')).toBeTruthy());
  const shown = document.querySelector(`[aria-label="Count Savings in net worth"]`);
  expect(shown?.getAttribute('aria-checked')).toBe('false');
});

it('drops an answer from before the change, for a range that was chosen meanwhile', async () => {
  const saved = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  let asked = 0;
  serve(household, async ({ method, path }) => {
    if (method === 'PATCH') return saved.promise;
    if (!path.endsWith('1m')) return;
    asked += 1;
    if (asked > 1) return;
    await late.promise;
    return Response.json(buildNetWorth(household, '1m', on));
  });
  open();
  await section();
  fireEvent.click(counts('Savings'));
  fireEvent.click(screen.getByRole('radio', { name: 'Past month' }));
  await waitFor(() => expect(asked).toBe(1));
  saved.resolve();
  await waitFor(() => expect(asked).toBe(2));
  late.resolve();
  await screen.findAllByRole('columnheader', { name: 'Apr 17, 2026' });
  expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/);
  expect(isOn('Savings')).toBe('false');
});

it('takes no second press until the new figures are here', async () => {
  const figures = Promise.withResolvers<void>();
  let isSaved = false;
  const sent = serve(household, ({ method, path }) => {
    if (method === 'PATCH') isSaved = true;
    return isSaved && path.startsWith('/api/net-worth') ? figures.promise : undefined;
  });
  open();
  await section();
  fireEvent.click(counts('Savings'));
  await waitFor(() => expect(sent.at(-1)?.path).toMatch(/net-worth/));
  await waitFor(() => expect(isSaved).toBe(true));
  await act(async () => {});
  fireEvent.click(counts('Savings'));
  figures.resolve();
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/));
  expect(sent.filter(({ method }) => method === 'PATCH')).toHaveLength(1);
});

it('asks again after a change to transactions, and on another day', async () => {
  let isDown = false;
  const sent = serve(household, () => (isDown ? refusal(400, 'down', 'Down') : undefined));
  const { client } = openCard();
  await screen.findByText('$1,450.00');
  await act(() => invalidate(client, 'transactions'));
  expect(sent).toHaveLength(2);
  expect(screen.queryByRole('alert')).toBeNull();
  isDown = true;
  await act(() => invalidate(client, 'transactions'));
  expect(sent).toHaveLength(3);
  expect(screen.getByText('$1,450.00')).toBeTruthy();
  isDown = false;
  onTestFinished(() => learnToday(null));
  act(() => learnToday(addDays(on, 1)));
  await waitFor(() => expect(sent).toHaveLength(4));
});

it('compares nothing on the first day of the records', async () => {
  serve([held(1, 'Everyday', [10_00, 20_00], { since: on })]);
  open('?range=all');
  expect(await figure(/^Net worth today/)).toBe('$20.00');
  const headings = screen.getAllByRole('columnheader').map((heading) => heading.textContent);
  expect(headings).toEqual(expect.arrayContaining(['Account', 'Today', 'Counts']));
  expect(headings).not.toContain('Change');
});

it('can count an account again when none does', async () => {
  serve([held(1, 'Everyday', [10_00, 20_00], { counted: false })]);
  open();
  expect(await screen.findByText('None of these accounts counts. Turn one on below.')).toBeTruthy();
  fireEvent.click(counts('Everyday'));
  expect(await figure(/^Net worth today/)).toMatch(/^\$20\.00/);
});

it('points to the accounts when there are none, and tries again after a failure', async () => {
  let isDown = true;
  serve([], ({ path }) =>
    isDown && path.startsWith('/api/net-worth') ? refusal(400, 'down', 'Down') : undefined,
  );
  open();
  await screen.findByRole('alert');
  isDown = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  const link = await screen.findByRole('link', { name: 'Go to your accounts' });
  expect(link.getAttribute('href')).toBe('/accounts');
});

it('hides every amount while amounts are hidden', async () => {
  serve(household);
  open('?chart=sides', true);
  await section();
  expect(document.querySelector('main')?.textContent).not.toMatch(/\$\d/);
});

/** The card by itself, with the client that it asks through. */
function openCard() {
  const client = createQueryClient();
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <NetWorthCard title="Net worth" /> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider client={client}>
      <PrivacyProvider hidden={false}>
        <RouterProvider router={router as never} />
      </PrivacyProvider>
    </QueryClientProvider>,
  );
  return { client };
}

describe('the card on the overview', () => {
  it('has the past year in the leading currency, and today in the other', async () => {
    const sent = serve([...household, held(5, 'Old', [1, 1], { counted: false })]);
    const { textContent } = await loadCard('net-worth');
    expect(textContent).toBe(
      'Net worthSince May 17, 2025, CAD$1,450.00Up $250.00 (20.8%)Also US$77.00 in USD',
    );
    expect(screen.getAllByRole('img').map((line) => line.getAttribute('aria-label'))).toEqual([
      'Net worth in Canadian dollars since May 17, 2025',
    ]);
    expect(sent.map(({ path }) => path)).toEqual(['/api/net-worth?range=1y']);
  });

  it('has another currency when the default one has no figure', async () => {
    serve([held(1, 'Empty', [0, 0]), held(4, 'Dollars', [70_00, 77_00], { currency: 'USD' })]);
    const { textContent } = await loadCard('net-worth');
    expect(textContent).toMatch(/Since May 17, 2025, USDUS\$77\.00Up US\$7\.00/);
    expect(textContent, 'nothing in CAD').not.toContain('Also');
  });

  it('says that the records are not complete, without a percentage', async () => {
    serve([
      held(1, 'Everyday', [10_00, 20_00]),
      held(2, 'Savings', [5_00, 5_00], { since: '2026-05-02' }),
    ]);
    const { textContent } = await loadCard('net-worth');
    expect(textContent).toContain('$25.00Up $15.00The records are only complete from May 2, 2026.');
    expect(textContent).not.toContain('%');
  });

  it('has no percentage either when such an account was closed since', async () => {
    serve(moved);
    const { textContent } = await loadCard('net-worth');
    expect(textContent).toContain('$31,000.00');
    expect(textContent).toContain('The records are only complete from Sep 1, 2025.');
    expect(textContent).not.toContain('%');
  });

  it('compares nothing on the first day of the records', async () => {
    serve([held(1, 'Everyday', [10_00, 20_00], { since: on })]);
    const card = await loadCard('net-worth');
    expect(card.textContent).toMatch(/^Net worthToday, CAD\$20\.00The records/);
    expect(within(card).queryByRole('img')).toBeNull();
  });

  it('says that there is nothing yet', async () => {
    serve([held(1, 'Everyday', [10_00, 20_00], { counted: false })]);
    expect((await loadCard('net-worth')).textContent).toMatch(/once an account that counts/);
  });

  it('hides every amount', async () => {
    serve(household);
    const { textContent } = await loadCard('net-worth', { isHidden: true });
    expect(textContent).toContain('••••');
    expect(textContent).not.toMatch(anyAmount);
  });
});
