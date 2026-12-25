import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupAccounts } from '@/shared/accounts';
import { resolveRange } from '@/shared/dates';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import type { PlacedCard } from '@/shared/overview';
import { buildReport, reportQuery } from '@/shared/reports';
import { buildSpending, spendingQuery } from '@/shared/spending';
import { type TrackerSettings, trackerFigures, trackerLines } from '@/shared/trackers';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import {
  refusal,
  type SentRequest,
  stubServer,
  testAccount,
} from '@/web/features/accounts/testing';
import { testRow } from '@/web/features/transactions/testing';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { type OverviewCardEntry, overviewCards } from './registry';

const on = '2026-05-17';
let made = 100;
/** Positive for money in. */
const line = (
  date: string,
  amount: number,
  path: string[],
  rest: Partial<LedgerLine> = {},
): LedgerLine => {
  made += 1;
  const side = amount < 0 ? 'expense' : 'income';
  return {
    id: testId(made),
    transactionId: testId(made),
    parentId: null,
    accountId: testId(1),
    currency: 'CAD',
    date,
    amount,
    payeeId: testId(40),
    payeeName: 'Harbour Bakery',
    categoryId: path.at(-1) ?? null,
    rootCategoryId: path[0] ?? null,
    categoryPath: path,
    kind: side,
    countsAs: side,
    tagIds: [],
    notes: null,
    originalDescription: null,
    status: 'cleared',
    reviewed: true,
    flag: null,
    recurringOccurrenceId: null,
    planSection: null,
    inPlan: true,
    inReports: true,
    ...rest,
  };
};
const [food, groceries, car, pay] = [testId(10), testId(11), testId(13), testId(16)] as const;
const base = [
  line('2026-04-10', -10000, [food, groceries]),
  line('2026-04-30', -6000, [car]),
  line('2026-04-15', 300000, [pay]),
  line('2026-05-02', -8000, [food, groceries]),
  line('2026-05-03', -1500, [car]),
  line('2026-05-04', -4500, [car], { currency: 'USD', accountId: testId(3) }),
  line('2026-05-15', 310000, [pay]),
];
const tracked: TrackerSettings = {
  ...{ name: 'Food at home', kind: 'category', itemIds: [food], accountIds: null },
  ...{ currency: 'CAD', monthlyTarget: 20_000, averageMonths: 3 },
};
const accounts = {
  groups: groupAccounts([
    testAccount(1, 'Everyday', { balance: 250000 }),
    testAccount(4, 'Savings', { balance: 1000000 }),
    testAccount(3, 'Travel card', {
      kind: 'credit',
      type: 'credit_card',
      currency: 'USD',
      balance: -4500,
    }),
  ]),
  hiddenCount: 1,
};

interface Records {
  lines?: LedgerLine[];
  since?: string | null;
  stored?: PlacedCard[];
  /** Answers in the place of the server when it gives something. */
  answer?: (request: SentRequest) => Response | object | undefined;
}

/** Answers as the server does, from these lines. */
function serve({ lines = base, since = '2025-01-01', stored = [], answer }: Records = {}) {
  let layout = stored;
  return stubServer((request) => {
    const own = answer?.(request);
    if (own) return own;
    const url = new URL(request.path, 'http://localhost');
    const params = Object.fromEntries(url.searchParams);
    switch (url.pathname) {
      case '/api/overview/layout':
        if (request.method === 'GET') return { cards: layout };
        layout = (request.body as { cards: PlacedCard[] }).cards;
        return null;
      case '/api/reference':
        return testReference;
      case '/api/spending': {
        const query = spendingQuery.parse(params);
        return buildSpending(lines, query, testReference, { on, since });
      }
      case '/api/reports': {
        const { dates } = filterQuery.parse(params);
        if (!dates) throw new Error('Expected dates');
        return buildReport(
          lines,
          reportQuery.parse(params),
          testReference,
          resolveRange(dates, on),
        );
      }
      case '/api/transactions':
        return {
          items: lines.length > 0 ? [testRow(200), testRow(201, { amount: 5000 })] : [],
          nextCursor: null,
        };
      case '/api/transactions/totals':
        return lines.length > 0
          ? {
              count: 1234,
              partly: 0,
              currencies: [{ currency: 'CAD', count: 1234, in: 700, out: -9900, net: -9200 }],
            }
          : { count: 0, partly: 0, currencies: [] };
      case '/api/trackers': {
        const { figures } = trackerFigures(trackerLines(lines, tracked), tracked, 80, {
          on,
          since,
        });
        const about = { id: testId(50), name: tracked.name, settings: tracked, problem: null };
        const trackers = [{ ...about, gone: { items: 0, accounts: 0 }, figures }];
        const range = { from: '2026-05-01', to: on };
        return { month: '2026-05', range, since, trackers: lines.length > 0 ? trackers : [] };
      }
      case '/api/accounts':
        return lines.length > 0 ? accounts : { groups: [], hiddenCount: 0 };
      default:
        throw new Error(`Nothing answers ${request.path}`);
    }
  });
}

function open(isHidden = false) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }));
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return router;
}
const titles = overviewCards.map(({ title }) => title);
const card = (title: string) => screen.findByRole('region', { name: title });
/** The text of a card once it has loaded. */
const textOf = async (title: string) => {
  const found = await card(title);
  await waitFor(() => expect(within(found).queryByRole('status')).toBeNull());
  return found.textContent ?? '';
};
const shownCards = () =>
  screen
    .getAllByRole('region', { hidden: true })
    .map((region) => region.getAttribute('aria-label') ?? '')
    .filter((name) => titles.includes(name));
const cardsOf = ({ body }: SentRequest) => (body as { cards: PlacedCard[] }).cards;
const saves = (sent: SentRequest[]) => sent.filter(({ method }) => method === 'PUT').map(cardsOf);
const arrangePanel = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Arrange cards' }));
  return screen.findByRole('dialog', { name: 'Arrange cards' });
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 17, 12) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the cards', () => {
  it('show the figures of the pages they lead to', async () => {
    serve();
    open();
    const spending = await textOf('Spending this month');
    expect(spending).toMatch(/May 1 – 17, 2026, CAD/);
    expect(spending).toMatch(/\$95\.00.*Down \$5\.00 \(5\.0%\)/);
    expect(spending).toMatch(/\$100\.00 by this day in Apr 2026/);
    expect(spending).toMatch(/Also US\$45\.00 in USD/);
    expect(await textOf('Top categories')).toMatch(/Food.*84\.2%.*\$80\.00.*Car.*15\.8%.*\$15\.00/);
    const food = within(await card('Top categories')).getByRole('link', { name: 'Food' });
    expect(food.getAttribute('href')).toBe(
      `/reports/category/${testId(10)}?date=recent-1-month&type=spending`,
    );
    expect(await textOf('Spending by month')).toMatch(/\$255\.00/);
    expect(await textOf('Income by month')).toMatch(/\$6,100\.00/);
    expect(await textOf('Cash flow')).toMatch(/\$5,845\.00.*In \$6,100\.00, out \$255\.00/);
    expect(await textOf('Recent transactions')).toMatch(/Harbour Bakery.*-\$12\.50.*\$50\.00/);
    expect(await textOf('To review')).toMatch(/1,234 transactions/);
    const balances = await textOf('Account balances');
    expect(balances).toMatch(/Cash\$12,500\.00Everyday\$2,500\.00Savings\$10,000\.00/);
    expect(balances).toMatch(/Credit-US\$45\.00Travel card-US\$45\.00/);
    expect(await textOf('Trackers')).toMatch(/May 2026.*Food at home.*\$80\.00 of \$200\.00/);
  });

  it('ask for each thing once, and two cards share what both need', async () => {
    const sent = serve();
    open();
    await Promise.all(titles.map(textOf));
    const paths = sent.map(({ path }) => path);
    expect(new Set(paths).size, paths.join('\n')).toBe(paths.length);
    expect(paths.map((path) => path.split('?')[0]).sort()).toEqual([
      '/api/accounts',
      '/api/overview/layout',
      '/api/reference',
      '/api/reports',
      '/api/spending',
      '/api/trackers',
      '/api/transactions',
      '/api/transactions/totals',
    ]);
  });

  it.each(overviewCards)('$id has its title, and leads to its page', async ({ title, detail }) => {
    serve();
    open();
    await textOf(title);
    const heading = within(await card(title)).getByRole('heading', { level: 2, name: title });
    const href = within(heading).getByRole('link').getAttribute('href');
    expect(href?.split('?')[0]).toBe(detail);
  });

  it('keep their titles while they load, and say when they fail', async () => {
    serve({
      answer: ({ path }) =>
        path.startsWith('/api/overview') ? undefined : refusal(400, 'validation', 'No'),
    });
    open();
    for (const title of titles) {
      const alert = await within(await card(title)).findByRole('alert');
      expect(alert.textContent, title).toContain('could not load');
      expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
    }
  });

  it('say what will be there when there are no records', async () => {
    serve({ lines: [], since: null });
    open();
    for (const title of titles) {
      expect(await textOf(title), title).toMatch(/no |nothing|follow what you spend/i);
      expect(within(await card(title)).queryByRole('alert')).toBeNull();
    }
  });

  it('leave out a currency that has only income, as the spending page does', async () => {
    const abroad = { currency: 'USD', accountId: testId(3) } as const;
    serve({ lines: [line('2026-05-15', 310000, [pay]), line('2026-05-04', -4500, [car], abroad)] });
    open();
    expect(await textOf('Spending this month')).toMatch(/2026, USD.*US\$45\.00/);
    expect(await textOf('Top categories')).toMatch(/2026, USD.*Car.*100\.0%.*US\$45\.00/);
    cleanup();
    serve({ lines: [line('2026-05-15', 310000, [pay])] });
    open();
    expect(await textOf('Spending this month')).toMatch(/Nothing spent yet/);
  });

  it('hide every amount in privacy mode', async () => {
    serve();
    open(true);
    for (const title of titles) {
      expect(await textOf(title), title).not.toMatch(/\d[\d,]*\.\d{2}|\$\s?\d/);
    }
  });

  it('give no percentage against a month the records cover in part, and say since when', async () => {
    serve({ since: '2026-04-05' });
    open();
    const text = await textOf('Spending this month');
    expect(text).toMatch(/Down \$5\.00/);
    expect(text).not.toMatch(/%|new/);
    expect(text).toMatch(/Records begin on Apr 5, 2026/);
  });

  it('say why there is nothing to compare with', async () => {
    serve({ since: '2026-05-01', lines: base.filter(({ date }) => date >= '2026-05-01') });
    open();
    expect(await textOf('Spending this month')).toMatch(/There are no records from those days/);
  });

  it('do not take the page down when one of them breaks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The answer is not what the card expects.
    let isBroken = true;
    serve({
      answer: ({ path }) =>
        isBroken && path.startsWith('/api/accounts') ? { groups: [{}] } : undefined,
    });
    open();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Account balances could not be shown');
    expect(
      within(await card('Account balances')).getByRole('link', { name: 'Account balances' }),
    ).toBeTruthy();
    expect(await textOf('To review')).toMatch(/1,234/);
    isBroken = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(async () => expect(await textOf('Account balances')).toMatch(/Everyday/));
  });
});

describe('the arrangement', () => {
  it('is the default one until the owner changes it', async () => {
    serve();
    open();
    await card('Spending this month');
    expect(shownCards()).toEqual(titles);
  });

  it('is the stored one, whatever cards came or went since', async () => {
    serve({
      stored: [
        { id: 'accounts', visible: true },
        { id: 'gone', visible: true },
        { id: 'cash-flow', visible: false },
        { id: 'spending-month', visible: true },
      ],
    });
    open();
    await card('Account balances');
    expect(shownCards()).toEqual([
      'Account balances',
      'Trackers',
      // These follow the cash flow by default, which is hidden here.
      'Recent transactions',
      'To review',
      'Spending this month',
      'Top categories',
      'Spending by month',
      'Income by month',
    ]);
  });

  it('hides a card, saves that, and shows it again in its place', async () => {
    const sent = serve();
    open();
    const panel = await arrangePanel();
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show Cash flow' }));
    await waitFor(() => expect(shownCards()).not.toContain('Cash flow'));
    await waitFor(() => expect(saves(sent)).toHaveLength(1));
    expect(saves(sent)[0]).toEqual(
      overviewCards.map(({ id }) => ({ id, visible: id !== 'cash-flow' })),
    );
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show Cash flow' }));
    await waitFor(() => expect(shownCards()).toEqual(titles));
  });

  it('moves a card with the arrow keys, says where it is, and saves the order', async () => {
    const sent = serve();
    open();
    const panel = await arrangePanel();
    const handle = within(panel).getByRole('button', { name: 'Move Top categories' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(shownCards().slice(0, 2)).toEqual(['Top categories', 'Spending this month']),
    );
    expect(within(panel).getByText('Top categories is now 1 of 9')).toBeTruthy();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Top categories');
    await waitFor(() => expect(saves(sent)).toHaveLength(1));
    expect(
      saves(sent)[0]
        ?.slice(0, 2)
        .map(({ id }) => id),
    ).toEqual(['top-categories', 'spending-month']);
  });

  it('puts everything back', async () => {
    const sent = serve({ stored: [{ id: 'accounts', visible: false }] });
    open();
    const panel = await arrangePanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Put everything back' }));
    await waitFor(() => expect(shownCards()).toEqual(titles));
    await waitFor(() => expect(saves(sent)).toEqual([[]]));
  });

  it('goes back to what is stored when a change could not be saved', async () => {
    serve({
      answer: ({ method }) =>
        method === 'PUT' ? refusal(500, 'unexpected', 'The disk is full') : undefined,
    });
    open();
    const panel = await arrangePanel();
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show Cash flow' }));
    expect(await screen.findByText('The disk is full')).toBeTruthy();
    await waitFor(() => expect(shownCards()).toEqual(titles));
  });

  it('says so when every card is hidden, with a way back', async () => {
    serve({ stored: overviewCards.map(({ id }) => ({ id, visible: false })) });
    open();
    expect(await screen.findByText('Every card is hidden')).toBeTruthy();
    expect(await arrangePanel()).toBeTruthy();
  });

  it('offers to try again when it could not load', async () => {
    let isDown = true;
    serve({
      answer: ({ path }) =>
        isDown && path === '/api/overview/layout' ? refusal(400, 'validation', 'No') : undefined,
    });
    open();
    const alert = await screen.findByRole('alert');
    isDown = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await textOf('To review')).toMatch(/1,234/);
  });
});

it('has a card once, with an id the server takes', () => {
  const ids = overviewCards.map(({ id }: OverviewCardEntry) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
});
