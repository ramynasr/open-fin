import { and, eq, gt } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import type { Filter } from '../../../shared/filters.ts';
import { type LedgerFilter, latestLines, ledgerLines, recordsBegin } from '../../lib/ledger.ts';
import { createTestDb } from '../../lib/testing.ts';
import { fillLedger } from '../../lib/testing-ledger.ts';
import { listTransactions, recentTransactions, totalTransactions } from './read.ts';

/** How SQLite goes about it, which says more than a time that depends on the machine. */
const db = createTestDb();
beforeAll(() => {
  fillLedger(db, 3000);
  // As it mostly is, few are pending, so that a page has more than those.
  const { status, date } = transactions;
  const isLater = and(eq(status, 'pending'), gt(date, '2023-02-01'));
  db.update(transactions).set({ status: 'cleared' }).where(isLater).run();
});

/** The plan of each query on transactions that this runs, in turn. */
function plansOf(run: () => unknown): string[] {
  const prepare = vi.spyOn(db.$client, 'prepare');
  run();
  const queries = prepare.mock.calls.map(([query]) => query);
  prepare.mockRestore();
  return queries
    .filter((query) => query.includes('from "transactions"'))
    .map((query) => {
      // The plan is the same for any values, but there must be one for each.
      const values = Array((query.match(/\?/g) ?? []).length).fill(null);
      const steps = db.$client.prepare(`explain query plan ${query}`).all(...values);
      return (steps as { detail: string }[]).map(({ detail }) => detail).join('\n');
    });
}

const march = { from: '2025-03-01', to: '2025-03-31' };
const inMarch: Filter = { dates: { kind: 'fixed', ...march } };
const byDate = { sort: 'date', order: 'desc', limit: 20 } as const;

const scan = /^SCAN transactions\b/m;
const ofAccountInDays =
  'SEARCH transactions USING INDEX transactions_account_date (account_id=? AND date>? AND date<?)';
const inDays = 'SEARCH transactions USING INDEX transactions_date (date>? AND date<?)';

describe('one month', () => {
  const planOf = (filter: Partial<LedgerFilter>) =>
    plansOf(() => ledgerLines(db, { scope: 'reports', ...march, ...filter })).join('\n');

  it('of one account or of several is found by account and date', () => {
    for (const accountIds of [['everyday'], ['everyday', 'card']]) {
      const plan = planOf({ accountIds });
      expect(plan).toContain(ofAccountInDays);
      expect(plan).not.toMatch(scan);
    }
  });

  it('of all accounts is found by date, and of a category by both', () => {
    expect(planOf({})).toContain(inDays);
    expect(planOf({})).not.toMatch(scan);
    const ofCategory = planOf({ categoryIds: ['food'] });
    expect(ofCategory).toContain('transactions_category (category_id=? AND date>? AND date<?)');
    expect(ofCategory).not.toMatch(scan);
  });

  it('of one account takes no look at the others in the register either', () => {
    const filter: Filter = { accountIds: ['everyday'], ...inMarch };
    const plans = [
      ...plansOf(() => listTransactions(db, filter, byDate)),
      ...plansOf(() => totalTransactions(db, filter)),
    ];
    expect(plans.length).toBeGreaterThan(2);
    expect(plans[0]).toContain(ofAccountInDays);
    for (const plan of plans) expect(plan).not.toMatch(scan);
  });
});

it('finds the lines of given transactions by their ids and those of their splits', () => {
  const [plan] = plansOf(() => ledgerLines(db, { scope: 'all', transactionIds: ['one', 'two'] }));
  expect(plan).toContain('MULTI-INDEX OR');
  expect(plan).not.toMatch(scan);
});

it('reads all rows as they lie when nothing limits them', () => {
  // Through the index on the date it would look up each of them.
  const [plan] = plansOf(() => ledgerLines(db, { scope: 'all', flagged: true }));
  expect(plan).toMatch(/^SCAN transactions$/m);
});

describe('a range of dates', () => {
  const planOf = (filter: Partial<LedgerFilter>) =>
    plansOf(() => ledgerLines(db, { scope: 'reports', ...filter })).at(-1);

  it('that holds most of the records is read as they lie, and a shorter one by its index', () => {
    // The records are of 2023-01-01 to 2026-06-30.
    for (const range of [{ from: '2023-06-01' }, { to: '2026-01-31' }, { to: '2199-12-31' }]) {
      expect(planOf(range)).toMatch(/^SCAN transactions$/m);
    }
    for (const range of [{ from: '2025-01-01' }, { to: '2024-06-30' }, { from: '2199-01-01' }]) {
      expect(planOf(range)).toMatch(/^SEARCH transactions USING INDEX transactions_date /m);
    }
  });

  it('of one account goes by the account, however long it is', () => {
    const plan = planOf({ from: '2023-01-02', accountIds: ['everyday'] });
    expect(plan).toMatch(/^SEARCH transactions USING INDEX transactions_\w+ \(account_id=\?/m);
  });

  it('is the shorter of two when one filter is within another', () => {
    const wide = { scope: 'reports', from: '2023-01-02', to: '2026-06-29' } as const;
    expect(planOf({ ...march, within: wide })).toContain(inDays);
    expect(planOf({ ...wide, within: { scope: 'reports', ...march } })).toContain(inDays);
  });
});

describe('the register over nearly all days', () => {
  const wide = { from: '2023-01-02', to: '2026-06-29' };
  const filter: Filter = { dates: { kind: 'fixed', ...wide } };
  const byAmount = { sort: 'amount', order: 'desc', limit: 500 } as const;

  it('reads the records as they lie for the totals and the order by amount', () => {
    const inWide = [
      plansOf(() => totalTransactions(db, filter)),
      plansOf(() => listTransactions(db, filter, byAmount)),
    ];
    const inMonth = [
      plansOf(() => totalTransactions(db, inMarch)),
      plansOf(() => listTransactions(db, inMarch, byAmount)),
    ];
    const matching = (plans: string[]) => plans.find((plan) => plan.includes('matched'));
    for (const plans of inWide) expect(matching(plans)).toMatch(/^SCAN transactions$/m);
    for (const plans of inMonth) expect(matching(plans)).toContain(inDays);
  });

  it('has what the lines of those days come to', () => {
    const all = ledgerLines(db, { scope: 'all' });
    const lines = all.filter(({ date }) => date >= wide.from && date <= wide.to);
    expect(all.length).toBeGreaterThan(lines.length);
    const sum = (some: typeof lines) => some.reduce((total, { amount }) => total + amount, 0);
    const byTransaction = [...Map.groupBy(lines, ({ transactionId }) => transactionId)];
    const rows = byTransaction.map(([id, own]) => ({
      id,
      date: own[0]?.date ?? '',
      amount: sum(own),
    }));

    const { count, currencies } = totalTransactions(db, filter);
    expect(count).toBe(rows.length);
    expect(currencies).toEqual(
      ['CAD', 'USD'].map((currency) => {
        const own = lines.filter((line) => line.currency === currency);
        return {
          currency,
          count: new Set(own.map(({ transactionId }) => transactionId)).size,
          in: sum(own.filter(({ amount }) => amount > 0)),
          out: sum(own.filter(({ amount }) => amount < 0)),
          net: sum(own),
        };
      }),
    );

    const listed: { id: string; amount: number }[] = [];
    let cursor: string | undefined;
    do {
      const page = listTransactions(db, filter, { ...byAmount, cursor });
      listed.push(...page.items.map(({ id, matchedAmount }) => ({ id, amount: matchedAmount })));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const later = (a: string, b: string) => (a > b ? -1 : a < b ? 1 : 0);
    const inOrder = rows.toSorted(
      (a, b) => b.amount - a.amount || later(a.date, b.date) || later(a.id, b.id),
    );
    expect(listed).toEqual(inOrder.map(({ id, amount }) => ({ id, amount })));
  });
});

it('takes the latest lines from the index on the date, without sorting all that match', () => {
  const filter = { scope: 'all', wouldCountAs: 'expense', within: { scope: 'reports' } } as const;
  const after = { date: '2025-03-31', id: 'row' };
  const [first, next] = [undefined, after].map((place) =>
    plansOf(() => latestLines(db, filter, { after: place, limit: 50 })).at(-1),
  );
  expect(first).toContain('SCAN transactions USING INDEX transactions_date');
  expect(next).toContain('SEARCH transactions USING INDEX transactions_date (date<?)');
  for (const plan of [first, next]) expect(plan).toContain('FOR LAST TERM OF ORDER BY');
});

it('begins a page of the latest lines where the one before ended', () => {
  const run = vi.spyOn(db.$client, 'prepare');
  const filter = { scope: 'all', from: '2023-01-02', to: '2026-06-29' } as const;
  latestLines(db, filter, { after: { date: '2025-03-31', id: 'row' }, limit: 50 });
  const query = run.mock.calls.map(([text]) => text).at(-1);
  run.mockRestore();
  // Only one last day, that of the page, and the first day of the filter.
  expect(query?.match(/"transactions"\."date" <= \?/g)).toHaveLength(1);
  expect(query?.match(/"transactions"\."date" >= \?/g)).toHaveLength(1);
});

describe('a page of the register', () => {
  const inOrder = 'SCAN transactions USING INDEX transactions_date\n';

  it('has what cleared from the index on the date, without grouping what matches', () => {
    // No index says what is pending, so the first page looks for that on its own.
    const [pending, cleared, ...others] = plansOf(() => listTransactions(db, {}, byDate));
    expect(pending).toMatch(/^SCAN transactions$/m);
    expect(cleared).toContain(inOrder);
    for (const plan of others) expect(plan).not.toMatch(scan);
    expect(`${pending}\n${cleared}`).not.toContain('GROUP BY');
  });

  it('goes on where the one before ended', () => {
    const last = { sort: 'date', order: 'desc' } as const;
    const { nextCursor } = listTransactions(db, {}, { ...last, limit: 500 });
    const cursor = nextCursor ?? undefined;
    const plans = plansOf(() => listTransactions(db, {}, { ...last, limit: 20, cursor }));
    expect(plans[0]).toContain('SEARCH transactions USING INDEX transactions_date (date<?)');
    for (const plan of plans) expect(plan).not.toMatch(scan);
  });

  it('of one account is in the order of its own index', () => {
    const plans = plansOf(() => listTransactions(db, { accountIds: ['everyday'] }, byDate));
    expect(plans[1]).toContain('USING INDEX transactions_account_date (account_id=?)');
    expect(plans[1]).toContain('FOR LAST TERM OF ORDER BY');
    for (const plan of plans) expect(plan).not.toMatch(scan);
  });

  it('is the same for the latest transactions', () => {
    const plans = plansOf(() => recentTransactions(db));
    expect(plans[1]).toContain(inOrder);
    expect(plans.slice(2).some((plan) => scan.test(plan))).toBe(false);
  });

  it('reads the transactions it shows by their ids', () => {
    const plans = plansOf(() => listTransactions(db, {}, byDate));
    expect(plans[2]).toContain('sqlite_autoindex_transactions_1 (id=?)');
  });
});

it('finds the day the records begin at the start of the index on the date', () => {
  const plans = () =>
    (['all', 'reports', 'plan'] as const).flatMap((scope) =>
      plansOf(() => recordsBegin(db, scope)),
    );
  const expectInOrder = () => {
    for (const plan of plans()) {
      expect(plan).toMatch(/^SCAN transactions USING (COVERING )?INDEX transactions_date\n/);
      expect(plan).not.toContain('ORDER BY');
    }
  };
  expect(plans()).toHaveLength(3);
  expectInOrder();
  // Once SQLite has counted the records, it would begin with the accounts, which are few.
  db.$client.exec('begin; analyze');
  expectInOrder();
  db.$client.exec('rollback; analyze sqlite_schema');
});
