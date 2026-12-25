import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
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
  fireEvent.click(counts('Savings'));
  await waitFor(() => expect(isOn('Savings'), 'before the answer').toBe('false'));
  fireEvent.click(counts('Savings'));
  answers[0]?.resolve();
  await waitFor(async () => expect(await figure(/^Net worth today/)).toMatch(/^\$950\.00/));
  expect(isOn('Savings')).toBe('false');
  expect(cells('Savings').slice(0, 2), 'still says what it holds').toEqual(['$500.00', '$500.00']);
  expect(screen.getByText('2 of 3 accounts count')).toBeTruthy();

  const table = screen.getByRole('grid', { name: 'Accounts in net worth, CAD' });
  expect(
    document.getElementById(table.getAttribute('aria-describedby') ?? '')?.textContent,
  ).toMatch(/C counts the account/);
  act(() => table.focus());
  fireEvent.keyDown(table, { key: 'ArrowDown' });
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

it('says where the records begin, for all accounts and for one that is later', async () => {
  serve([
    held(1, 'Everyday', [10_00, 20_00], { since: '2026-03-01' }),
    held(2, 'Savings', [5_00, 5_00], { since: '2026-05-02' }),
    held(3, 'Old', [3_00, 3_00], { since: '2026-03-01', closedOn: '2026-05-01' }),
    held(5, 'New card', [0, 0], { ...card, since: null }),
  ]);
  open('?range=5y');
  const cad = within(await section());
  expect(cad.getByText(/^Records begin on Mar 1, 2026, so this covers less/)).toBeTruthy();
  expect(cad.getByText(/^The records of Savings \(May 2, 2026\) begin later/)).toBeTruthy();
  expect(cells('Savings')).toEqual(['No records', '$5.00', 'Up $5.00']);
  expect(cells('Old')).toEqual(['$3.00', 'Closed', 'Down $3.00 (100.0%)']);
  expect(row('Old').textContent).toMatch(/Closed on May 1, 2026/);
  expect(cells('New card')).toEqual(['No records', 'No records', '–']);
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

/** The card alone, as the overview will show it. */
function openCard() {
  const router = createRouter({
    routeTree: createRootRoute({ component: NetWorthCard }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

it('gives the overview a card without a frame or title, with a line for each currency', async () => {
  const sent = serve([...household, held(5, 'Old', [1, 1], { counted: false })]);
  openCard();
  await screen.findByText('$1,450.00');
  const shown = document.body.textContent;
  expect(shown).toMatch(/^Canadian dollars\$1,450\.00Up \$250\.00 \(20\.8%\) since May 17, 2025/);
  expect(shown).toMatch(/US dollarsUS\$77\.00Up US\$7\.00/);
  expect(screen.getAllByRole('img')).toHaveLength(2);
  // Those come from what it is put in.
  for (const role of ['heading', 'link', 'region']) expect(screen.queryByRole(role)).toBeNull();
  expect(sent.map(({ path }) => path)).toEqual(['/api/net-worth?range=1y']);
});

it('says on the card that there is nothing yet, or that it could not load', async () => {
  serve([]);
  openCard();
  expect(await screen.findByText(/once an account that counts has records/)).toBeTruthy();
  cleanup();
  let isDown = true;
  const refusal = () => Response.json({ error: { code: 'x', message: 'x' } }, { status: 400 });
  serve(household, () => (isDown ? refusal() : undefined));
  openCard();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Your net worth could not load');
  isDown = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('$1,450.00')).toBeTruthy();
});
