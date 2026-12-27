import { and, eq, gt } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import type { Filter } from '../../../shared/filters.ts';
import { type LedgerFilter, ledgerLines } from '../../lib/ledger.ts';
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
