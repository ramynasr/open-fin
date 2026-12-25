import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../db/client.ts';
import { accountBalanceAnchors, transactions } from '../../db/schema/index.ts';
import {
  accountBalance,
  balanceSeries,
  type LedgerFilter,
  ledgerLines,
  sumByAccount,
  sumByCategory,
  sumByPayee,
  sumByPeriod,
  sumByTag,
  totalsOf,
} from './ledger.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
} from './testing.ts';

let db: Db;
let chequing: string;
beforeEach(() => {
  db = createTestDb();
  chequing = addAccount(db).id;
});

const spend = (amount: number, values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: chequing, amount, ...values });
const amounts = (filter: Partial<LedgerFilter> = {}) =>
  ledgerLines(db, { scope: 'all', ...filter }).map((line) => line.amount);

describe('lines', () => {
  it('replace a split transaction by its parts', () => {
    const [food, home] = [addCategory(db, 'Food'), addCategory(db, 'Home')];
    const plain = spend(-500);
    const parent = spend(-10000, {
      parts: [
        { amount: -7000, categoryId: food.id },
        { amount: -3500, categoryId: home.id },
        { amount: 500, categoryId: food.id },
      ],
    });
    const lines = ledgerLines(db, { scope: 'all' });
    expect(lines.map(({ amount, transactionId }) => [amount, transactionId])).toEqual([
      [-500, plain.id],
      [-7000, parent.id],
      [-3500, parent.id],
      [500, parent.id],
    ]);
    expect(lines.map((line) => line.parentId)).toEqual([null, parent.id, parent.id, parent.id]);
  });

  it('take date, payee, status and review state from the parent of a split', () => {
    const payee = addPayee(db, 'Corner Grocer');
    const parent = spend(-900, { parts: [{ amount: -400 }, { amount: -500 }] });
    const change = { date: '2026-04-02', payeeId: payee.id, status: 'pending', reviewed: true };
    db.update(transactions)
      .set(change as Partial<typeof transactions.$inferInsert>)
      .where(eq(transactions.id, parent.id))
      .run();
    expect(ledgerLines(db, { scope: 'all', from: '2026-04-01' })).toMatchObject([
      { amount: -400, ...change, payeeName: 'Corner Grocer' },
      { amount: -500, ...change, payeeName: 'Corner Grocer' },
    ]);
  });

  it('leave out deleted transactions, and the parts of a deleted split', () => {
    const deletedAt = '2026-03-11T00:00:00.000Z';
    spend(-100);
    spend(-200, { deletedAt });
    spend(-300, { deletedAt, parts: [{ amount: -100 }, { amount: -200 }] });
    expect(amounts()).toEqual([-100]);
  });

  it('turn a split back into one line when all its parts are deleted', () => {
    spend(-300, { parts: [{ amount: -300, deletedAt: '2026-03-11T00:00:00.000Z' }] });
    expect(amounts()).toEqual([-300]);
  });

  it('come in date order', () => {
    spend(-1, { date: '2026-03-02' });
    spend(-2, { date: '2026-03-01' });
    expect(amounts()).toEqual([-2, -1]);
  });
});

describe('category kind', () => {
  it('comes from the root category, whatever the depth', () => {
    const root = addCategory(db, 'Income', { kind: 'income' });
    const pay = addCategory(db, 'Pay', { parentId: root.id });
    const bonus = addCategory(db, 'Bonus', { parentId: pay.id });
    spend(100000, { categoryId: bonus.id });
    expect(ledgerLines(db, { scope: 'all' })).toMatchObject([
      { kind: 'income', rootCategoryId: root.id, categoryPath: [root.id, pay.id, bonus.id] },
    ]);
  });

  it('follows the sign when there is no category', () => {
    spend(-100);
    spend(200);
    expect(ledgerLines(db, { scope: 'all' })).toMatchObject([
      { kind: 'expense', rootCategoryId: null, categoryPath: [] },
      { kind: 'income' },
    ]);
  });
});

describe('inclusion', () => {
  it('needs both the line and its account, separately for reports and plan', () => {
    const hidden = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
    spend(-1);
    spend(-2, { excludeFromReports: true });
    spend(-3, { excludeFromPlan: true });
    spend(-4, { accountId: hidden });
    expect(amounts({ scope: 'reports' })).toEqual([-1, -3]);
    expect(amounts({ scope: 'plan' })).toEqual([-1, -2, -4]);
    expect(ledgerLines(db, { scope: 'all' }).map((l) => [l.inReports, l.inPlan])).toEqual([
      [true, true],
      [false, true],
      [true, false],
      [false, true],
    ]);
  });

  it('can leave out one part of a split, or all of it through the parent', () => {
    spend(-30, { parts: [{ amount: -10, excludeFromReports: true }, { amount: -20 }] });
    spend(-70, { excludeFromReports: true, parts: [{ amount: -30 }, { amount: -40 }] });
    expect(amounts({ scope: 'reports' })).toEqual([-20]);
    expect(amounts({ scope: 'plan' })).toEqual([-10, -20, -30, -40]);
  });

  it('counts a transfer only where its flag was cleared, by its direction', () => {
    const moves = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
    spend(-5000, { categoryId: moves, excludeFromPlan: true, excludeFromReports: true });
    spend(-700, { categoryId: moves, excludeFromPlan: true });
    const reports = ledgerLines(db, { scope: 'reports' });
    expect(reports).toMatchObject([{ amount: -700, kind: 'transfer', countsAs: 'expense' }]);
    expect(totalsOf(reports)).toMatchObject([{ spending: 700, income: 0 }]);
    expect(totalsOf(ledgerLines(db, { scope: 'all' }))).toMatchObject([
      { spending: 0, income: 0, count: 2 },
    ]);
  });
});

describe('filters', () => {
  it('match any value within one filter and every filter at once', () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const [shop, cafe] = [addPayee(db, 'Shop').id, addPayee(db, 'Cafe').id];
    spend(-1, { payeeId: shop });
    spend(-2, { payeeId: cafe });
    spend(-3, { payeeId: shop, accountId: savings });
    spend(-4);
    expect(amounts({ payeeIds: [shop, cafe] })).toEqual([-1, -2, -3]);
    expect(amounts({ payeeIds: [shop, cafe], accountIds: [chequing] })).toEqual([-1, -2]);
    expect(amounts({ payeeIds: [] }), 'an empty list does not filter').toHaveLength(4);
  });

  it('include sub-categories, and uncategorised lines on request', () => {
    const food = addCategory(db, 'Food').id;
    const groceries = addCategory(db, 'Groceries', { parentId: food }).id;
    const home = addCategory(db, 'Home').id;
    spend(-1, { categoryId: food });
    spend(-2, { categoryId: groceries });
    spend(-3, { categoryId: home });
    spend(-4);
    expect(amounts({ categoryIds: [food] })).toEqual([-1, -2]);
    expect(amounts({ uncategorised: true })).toEqual([-4]);
    expect(amounts({ categoryIds: [groceries], uncategorised: true })).toEqual([-2, -4]);
    expect(amounts({ categoryIds: [food], exclude: ['categories'] })).toEqual([-3, -4]);
    expect(amounts({ uncategorised: true, exclude: ['categories'] })).toEqual([-1, -2, -3]);
  });

  it('find tags on the part or on its parent, and untagged lines on request', () => {
    const [trip, work] = [addTag(db, 'Trip').id, addTag(db, 'Work').id];
    spend(-1, { tagIds: [trip, work] });
    spend(-2);
    spend(-7, { tagIds: [trip], parts: [{ amount: -3, tagIds: [work] }, { amount: -4 }] });
    expect(amounts({ tagIds: [trip] })).toEqual([-1, -3, -4]);
    expect(amounts({ tagIds: [work] })).toEqual([-1, -3]);
    expect(amounts({ untagged: true })).toEqual([-2]);
    expect(amounts({ tagIds: [work], untagged: true })).toEqual([-1, -2, -3]);
    expect(amounts({ tagIds: [work], exclude: ['tags'] })).toEqual([-2, -4]);
    const tagged = ledgerLines(db, { scope: 'all', tagIds: [work] });
    expect(tagged.map((line) => line.tagIds.toSorted())).toEqual([
      [trip, work].toSorted(),
      [trip, work].toSorted(),
    ]);
  });

  it('keep lines without a payee when payees are left out', () => {
    const shop = addPayee(db, 'Shop').id;
    spend(-1, { payeeId: shop });
    spend(-2);
    expect(amounts({ payeeIds: [shop], exclude: ['payees'] })).toEqual([-2]);
  });

  it('cover dates, size of amount, status, kind, review state and flag', () => {
    spend(-1000, { date: '2026-01-31', status: 'pending' });
    spend(-2000, { date: '2026-02-01', reviewed: true });
    spend(3000, { date: '2026-02-28', flag: 'red' });
    expect(amounts({ from: '2026-02-01', to: '2026-02-28' })).toEqual([-2000, 3000]);
    expect(amounts({ minAmount: 2000, maxAmount: 2999 })).toEqual([-2000]);
    expect(amounts({ status: 'pending' })).toEqual([-1000]);
    expect(amounts({ kinds: ['income'] })).toEqual([3000]);
    expect(amounts({ reviewed: false })).toEqual([-1000, 3000]);
    expect(amounts({ flagged: true })).toEqual([3000]);
  });
});

describe('totals', () => {
  it('let refunds reduce spending', () => {
    const clothing = addCategory(db, 'Clothing').id;
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    spend(-12000, { categoryId: clothing });
    spend(4500, { categoryId: clothing });
    spend(200000, { categoryId: pay });
    spend(-1000, { categoryId: pay });
    expect(totalsOf(ledgerLines(db, { scope: 'reports' }))).toEqual([
      { currency: 'CAD', income: 199000, spending: 7500, refunds: 4500, net: 191500, count: 4 },
    ]);
  });

  it('never add two currencies together', () => {
    const dollars = addAccount(db, { name: 'US', currency: 'USD' }).id;
    spend(-100);
    spend(-250, { accountId: dollars });
    const { groups, totals } = sumByPeriod(ledgerLines(db, { scope: 'reports' }), 'month');
    expect(totals.map(({ currency, spending }) => [currency, spending])).toEqual([
      ['CAD', 100],
      ['USD', 250],
    ]);
    expect(groups.map(({ key, currency }) => [key, currency])).toEqual([
      ['2026-03', 'CAD'],
      ['2026-03', 'USD'],
    ]);
  });

  it('count a line under each of its tags but once in the grand total', () => {
    const [trip, work] = [addTag(db, 'Trip').id, addTag(db, 'Work').id];
    spend(-100, { tagIds: [trip, work] });
    spend(-30, { tagIds: [trip] });
    spend(-5);
    const { groups, totals } = sumByTag(ledgerLines(db, { scope: 'reports' }));
    const spending = Object.fromEntries(groups.map((group) => [group.key, group.spending]));
    expect(spending).toEqual({ [trip]: 130, [work]: 100, null: 5 });
    expect(totals).toMatchObject([{ spending: 135, count: 3 }]);
  });

  it('roll sub-categories up into every level above them', () => {
    const food = addCategory(db, 'Food').id;
    const out = addCategory(db, 'Eating out', { parentId: food }).id;
    const coffee = addCategory(db, 'Coffee', { parentId: out }).id;
    spend(-1, { categoryId: food });
    spend(-20, { categoryId: out });
    spend(-300, { categoryId: coffee });
    spend(-4000);
    const { groups, totals } = sumByCategory(ledgerLines(db, { scope: 'reports' }));
    const spending = Object.fromEntries(groups.map((group) => [group.key, group.spending]));
    expect(spending).toEqual({ [food]: 321, [out]: 320, [coffee]: 300, null: 4000 });
    expect(totals).toMatchObject([{ spending: 4321 }]);
  });

  it('group by payee, account and period', () => {
    const shop = addPayee(db, 'Shop').id;
    spend(-10, { payeeId: shop, date: '2025-12-31' });
    spend(-20, { date: '2026-01-01' });
    const lines = ledgerLines(db, { scope: 'reports' });
    const keys = (sum: { groups: { key: string | null; spending: number }[] }) =>
      sum.groups.map(({ key, spending }) => [key, spending]);
    expect(keys(sumByPayee(lines))).toEqual([
      [shop, 10],
      [null, 20],
    ]);
    expect(keys(sumByAccount(lines))).toEqual([[chequing, 30]]);
    expect(keys(sumByPeriod(lines, 'quarter'))).toEqual([
      ['2025-Q4', 10],
      ['2026-Q1', 20],
    ]);
  });
});

describe('balances', () => {
  const anchor = (date: string, balance: number) =>
    db
      .insert(accountBalanceAnchors)
      .values({ accountId: chequing, date, balance, source: 'manual' })
      .run();

  it('add the transactions after the latest anchor, up to and including the day', () => {
    anchor('2026-01-31', 100000);
    anchor('2026-02-28', 50000);
    spend(-999, { date: '2026-01-31' });
    spend(-10000, { date: '2026-02-01' });
    spend(-2000, { date: '2026-03-01' });
    spend(-300, { date: '2026-03-02' });
    expect(accountBalance(db, chequing, '2026-01-31')).toBe(100000);
    expect(accountBalance(db, chequing, '2026-02-01')).toBe(90000);
    expect(accountBalance(db, chequing, '2026-02-28')).toBe(50000);
    expect(accountBalance(db, chequing, '2026-03-01')).toBe(48000);
    expect(accountBalance(db, chequing, '2026-12-31')).toBe(47700);
  });

  it('work backwards from the first anchor, as far as there are records', () => {
    spend(-2000, { date: '2026-02-10' });
    spend(-500, { date: '2026-02-20' });
    anchor('2026-02-28', 10000);
    const dates = ['2026-02-09', '2026-02-10', '2026-02-19', '2026-02-20'];
    expect(balanceSeries(db, chequing, dates)).toEqual([
      { date: '2026-02-09', balance: null },
      { date: '2026-02-10', balance: 10500 },
      { date: '2026-02-19', balance: 10500 },
      { date: '2026-02-20', balance: 10000 },
    ]);
  });

  it('start from zero without an anchor', () => {
    expect(accountBalance(db, chequing, '2026-03-10')).toBe(0);
    spend(-250);
    expect(accountBalance(db, chequing, '2026-03-10')).toBe(-250);
  });

  it('count a split once, ignore exclusion flags and skip deleted rows', () => {
    anchor('2026-01-01', 0);
    spend(-300, { excludeFromReports: true, parts: [{ amount: -100 }, { amount: -200 }] });
    spend(-50, { deletedAt: '2026-03-11T00:00:00.000Z' });
    expect(accountBalance(db, chequing, '2026-03-31')).toBe(-300);
  });
});
