import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db/client.ts';
import { accounts, attachments, transactions } from '../../db/schema/index.ts';
import { saveAnchor, setOpeningBalance } from './anchors.ts';
import {
  accountBalance,
  balanceSeries,
  balancesOf,
  countsIn,
  type LedgerFilter,
  ledgerLines,
  matchedTransactions,
  postedBalance,
  readBalances,
  recordsBegin,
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
import { fillLedger } from './testing-ledger.ts';
import { setParts, updateTransactions } from './transactions.ts';

let db: Db;
let chequing: string;
beforeEach(() => {
  db = createTestDb();
  chequing = addAccount(db).id;
});

afterEach(() => {
  vi.useRealTimers();
});

const spend = (amount: number, values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: chequing, amount, ...values });
const amounts = (filter: Partial<LedgerFilter> = {}) =>
  ledgerLines(db, { scope: 'all', ...filter }).map((line) => line.amount);

describe('a line', () => {
  const both = { from: '2026-04-05', to: '2026-04-05' };

  it('has every field in its own type, with what a part takes from its split', () => {
    const food = addCategory(db, 'Food').id;
    const out = addCategory(db, 'Eating out', { parentId: food }).id;
    const [trip, work] = [addTag(db, 'Trip').id, addTag(db, 'Work').id];
    const { id: payeeId } = addPayee(db, 'Corner Shop');
    const split = spend(-1000, {
      ...{ date: '2026-04-05', payeeId, notes: 'Whole', originalDescription: 'CORNER 12' },
      ...{ status: 'pending', reviewed: true, flag: 'red', planSection: 'bill', tagIds: [trip] },
      parts: [
        { amount: -700, categoryId: out, notes: 'Lunch', tagIds: [work], excludeFromPlan: true },
        { amount: -300 },
      ],
    });
    const lines = ledgerLines(db, { scope: 'all', ...both });
    const lunch = lines.find(({ amount }) => amount === -700);
    const rest = lines.find(({ amount }) => amount === -300);
    const shared = {
      ...{ transactionId: split.id, parentId: split.id, accountId: chequing, currency: 'CAD' },
      ...{ date: '2026-04-05', payeeId, payeeName: 'Corner Shop', kind: 'expense' },
      ...{ originalDescription: 'CORNER 12', status: 'pending', reviewed: true, flag: 'red' },
      ...{ recurringOccurrenceId: null, planSection: 'bill', countsAs: 'expense', inReports: true },
    };
    expect({ ...lunch, tagIds: lunch?.tagIds.toSorted() }).toEqual({
      ...{ ...shared, id: lunch?.id, amount: -700, notes: 'Lunch', inPlan: false },
      ...{ categoryId: out, rootCategoryId: food, categoryPath: [food, out] },
      tagIds: [trip, work].toSorted(),
    });
    expect(rest).toEqual({
      ...{ ...shared, id: rest?.id, amount: -300, notes: null, inPlan: true, tagIds: [trip] },
      ...{ categoryId: null, rootCategoryId: null, categoryPath: [] },
    });
  });

  it('has nothing where nothing was given', () => {
    const { id } = spend(250, { date: '2026-04-05', excludeFromReports: true });
    expect(ledgerLines(db, { scope: 'all', ...both })).toEqual([
      {
        ...{ id, transactionId: id, parentId: null, accountId: chequing, currency: 'CAD' },
        ...{ date: '2026-04-05', amount: 250, payeeId: null, payeeName: null, tagIds: [] },
        ...{ categoryId: null, rootCategoryId: null, categoryPath: [], kind: 'income' },
        ...{ countsAs: null, notes: null, originalDescription: null, status: 'cleared' },
        ...{ reviewed: false, flag: null, recurringOccurrenceId: null, planSection: null },
        ...{ inPlan: true, inReports: false },
      },
    ]);
  });
});

describe('matched transactions', () => {
  it('are found once, with what their matching lines add up to', () => {
    const [food, home] = [addCategory(db, 'Food').id, addCategory(db, 'Home').id];
    const parts = [
      { amount: -700, categoryId: food },
      { amount: -500, categoryId: home },
      { amount: 200, categoryId: food },
    ];
    const split = spend(-1000, { parts });
    const plain = spend(-50, { categoryId: food });
    spend(-60, { categoryId: home });
    const matched = matchedTransactions(db, { scope: 'all', categoryIds: [food] });
    const rows = db.select().from(matched).all();
    for (const row of rows) row.matchedPartIds.sort();
    const filter: LedgerFilter = {
      scope: 'all',
      transactionIds: [split.id],
      categoryIds: [food],
    };
    const [groceries, refund] = ledgerLines(db, filter).map(({ id }) => id) as [string, string];
    expect(rows.toSorted((a, b) => a.matchedAmount - b.matchedAmount)).toEqual([
      {
        id: split.id,
        matchedAmount: -500,
        matchedIn: 200,
        matchedOut: -700,
        matchedPartIds: [groceries, refund].toSorted(),
      },
      { id: plain.id, matchedAmount: -50, matchedIn: 0, matchedOut: -50, matchedPartIds: [] },
    ]);
  });
});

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

  it('have the account and the date of the split in the row of the part itself', () => {
    // The ledger reads them from there, so nothing may write a part that has others.
    const other = addAccount(db, { name: 'Other' }).id;
    const { id } = spend(-900, { parts: [{ amount: -400 }, { amount: -500 }] });
    const { accountId, date, parentId } = transactions;
    const places = () =>
      db.select({ accountId, date }).from(transactions).where(eq(parentId, id)).all();
    const moved = { accountId: other, date: '2026-04-02' };

    updateTransactions(db, [id], moved, 'manual');
    expect(places()).toEqual([moved, moved]);
    const wrong = { accountId: chequing, date: '2020-01-01', amount: 0, parentId: id };
    db.insert(transactions).values(wrong).run();
    expect(places()).toEqual([moved, moved, moved]);
    db.update(transactions).set({ deletedAt: '2026-04-03' }).where(eq(parentId, id)).run();
    db.update(transactions).set({ date: '2026-05-01' }).where(eq(transactions.id, id)).run();
    expect(places()).toEqual(Array(3).fill({ ...moved, date: '2026-05-01' }));

    db.update(transactions).set({ deletedAt: null }).where(eq(parentId, id)).run();
    const parts = db.select().from(transactions).where(eq(parentId, id)).all();
    for (const change of [{ date: '2026-01-01' }, { accountId: chequing }]) {
      expect(() => updateTransactions(db, [parts[0]?.id ?? ''], change, 'manual')).toThrow();
    }
  });

  it('do not bring back what a part had before its parent changed', () => {
    const payee = addPayee(db, 'Old payee').id;
    const old = { payeeId: payee, flag: 'red', originalDescription: 'OLD' } as const;
    const { id } = spend(-900, { parts: [{ amount: -900 }] });
    db.update(transactions).set(old).where(eq(transactions.parentId, id)).run();
    expect(ledgerLines(db, { scope: 'all' })).toMatchObject([
      { payeeId: null, payeeName: null, flag: null, originalDescription: null },
    ]);
    expect(amounts({ payeeIds: [payee] })).toEqual([]);
  });

  it('leave out deleted transactions, and the parts of a deleted split', () => {
    const deletedAt = '2026-03-11T00:00:00.000Z';
    spend(-100);
    spend(-200, { deletedAt });
    spend(-300, { deletedAt, parts: [{ amount: -100 }, { amount: -200 }] });
    expect(amounts()).toEqual([-100]);
  });

  it('turn a split back into one line when all its parts are deleted', () => {
    const { id } = spend(-300, { parts: [{ amount: -300 }] });
    const deletedAt = '2026-03-11T00:00:00.000Z';
    db.update(transactions).set({ deletedAt }).where(eq(transactions.parentId, id)).run();
    expect(amounts()).toEqual([-300]);
  });

  it('come in date order', () => {
    spend(-1, { date: '2026-03-02' });
    spend(-2, { date: '2026-03-01' });
    expect(amounts()).toEqual([-2, -1]);
  });
});

describe('the day the records begin', () => {
  it('is that of the first transaction that is kept, in an account that reports include', () => {
    expect(recordsBegin(db)).toBeNull();
    const hidden = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
    spend(-1, { date: '2024-01-01', accountId: hidden });
    expect(recordsBegin(db)).toBeNull();
    expect(recordsBegin(db, 'all')).toBe('2024-01-01');
    const { id } = spend(-2, { date: '2025-02-01' });
    spend(-3, { date: '2025-03-01', parts: [{ amount: -1 }, { amount: -2 }] });
    expect(recordsBegin(db)).toBe('2025-02-01');
    db.update(transactions).set({ deletedAt: '2026-01-01' }).where(eq(transactions.id, id)).run();
    expect(recordsBegin(db)).toBe('2025-03-01');
    // The parts of a deleted split stay, but are no records.
    spend(-3, { date: '2024-06-01', deletedAt: '2026-01-01', parts: [{ amount: -3 }] });
    expect(recordsBegin(db)).toBe('2025-03-01');
  });

  it('is for the plan that of an account in the plan', () => {
    const unplanned = addAccount(db, { name: 'Old', excludeFromPlan: true }).id;
    spend(-1, { date: '2023-01-01', accountId: unplanned });
    expect(recordsBegin(db, 'plan')).toBeNull();
    const shared = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
    spend(-1, { date: '2024-01-01', accountId: shared });
    expect([recordsBegin(db, 'plan'), recordsBegin(db)]).toEqual(['2024-01-01', '2023-01-01']);
  });

  it('is the least of all that count, in every scope and whatever is left out', () => {
    const db = createTestDb();
    fillLedger(db, 3000);
    /** The way that reads everything. */
    const plain = (scope: LedgerFilter['scope']) => {
      const { excludeFromPlan, excludeFromReports } = accounts;
      const isLeftOut = scope === 'plan' ? excludeFromPlan : excludeFromReports;
      return db
        .select({ day: sql<string | null>`min(${transactions.date})` })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(
          and(
            isNull(transactions.parentId),
            isNull(transactions.deletedAt),
            scope === 'all' ? undefined : eq(isLeftOut, false),
          ),
        )
        .get()?.day;
    };
    const scopes = ['all', 'reports', 'plan'] as const;
    const days = () => scopes.map((scope) => recordsBegin(db, scope));

    const all = db.select().from(accounts).all();
    const seen = { apart: 0, none: 0 };
    // The records are of 2023-01-01 to 2026-06-30.
    for (const until of ['2022-12-31', '2023-01-02', '2024-07-01', '2026-06-20', '2026-06-30']) {
      // Only the whole ones, so that the parts of a split stay behind.
      const isGone = and(lte(transactions.date, until), isNull(transactions.parentId));
      db.update(transactions).set({ deletedAt: '2026-07-01' }).where(isGone).run();
      for (let round = 0; round < 2 ** all.length; round += 1) {
        for (const [nth, { id }] of all.entries()) {
          const excludeFromReports = Boolean(round & (1 << nth));
          const excludeFromPlan = Boolean((round * 5) & (1 << nth));
          const values = { excludeFromReports, excludeFromPlan };
          db.update(accounts).set(values).where(eq(accounts.id, id)).run();
        }
        const found = days();
        expect(found).toEqual(scopes.map(plain));
        if (new Set(found).size === 3) seen.apart += 1;
        if (found.includes(null)) seen.none += 1;
      }
    }
    expect(days()).toEqual([null, null, null]);
    expect(seen.apart).toBeGreaterThan(10);
    expect(seen.none).toBeGreaterThan(64);
    db.delete(transactions).run();
    expect(days()).toEqual([null, null, null]);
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
    expect(amounts({ inReports: true })).toEqual([-1, -3]);
    expect(amounts({ inReports: false })).toEqual([-2, -4]);
    expect(amounts({ scope: 'reports', inReports: false })).toEqual([]);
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
    expect(amounts({ inReports: false })).toEqual([-10, -30, -40]);
    expect(amounts({ scope: 'plan' })).toEqual([-10, -20, -30, -40]);
  });

  it('of an account applies to the plan as well', () => {
    const shared = addAccount(db, { name: 'Shared', excludeFromPlan: true }).id;
    spend(-1, { accountId: shared });
    spend(-20, { accountId: shared, parts: [{ amount: -15 }, { amount: -5 }] });
    spend(-30, { excludeFromPlan: true, parts: [{ amount: -30 }] });
    expect(amounts({ scope: 'plan' })).toEqual([]);
    expect(amounts({ scope: 'reports' })).toEqual([-1, -15, -5, -30]);
  });

  describe('of a transfer', () => {
    beforeEach(() => {
      const categoryId = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
      spend(-5000, { categoryId });
      spend(-700, { categoryId, excludeFromReports: false });
      spend(300, { categoryId, excludeFromPlan: false });
      spend(-40);
    });

    it('is the default, and clearing it counts the transfer by its direction', () => {
      const reports = ledgerLines(db, { scope: 'reports' });
      expect(reports.map((line) => [line.amount, line.kind, line.countsAs])).toEqual([
        [-700, 'transfer', 'expense'],
        [-40, 'expense', 'expense'],
      ]);
      expect(totalsOf(reports)).toMatchObject([{ spending: 740, income: 0 }]);
      expect(totalsOf(ledgerLines(db, { scope: 'plan' }))).toMatchObject([
        { spending: 40, income: 300 },
      ]);
    });

    it('counts the interest once a payment is split into principal and interest', () => {
      const [payment, transfer] = ledgerLines(db, { scope: 'all' });
      const interest = addCategory(db, 'Interest').id;
      const parts = [
        { amount: -3800, categoryId: transfer?.categoryId ?? null },
        { amount: -1200, categoryId: interest },
      ];
      setParts(db, payment?.id ?? '', parts, 'manual');
      expect(amounts({ scope: 'reports', categoryIds: [interest] })).toEqual([-1200]);
      expect(amounts({ scope: 'reports' })).not.toContain(-3800);
    });

    it('is judged line by line when excluded lines are shown too', () => {
      const lines = ledgerLines(db, { scope: 'all' });
      expect(lines.map((line) => countsIn(line, 'reports'))).toEqual([
        null,
        'expense',
        null,
        'expense',
      ]);
      expect(lines.map((line) => countsIn(line, 'plan'))).toEqual([
        null,
        null,
        'income',
        'expense',
      ]);
      expect(totalsOf(lines)).toMatchObject([{ spending: 740, income: 0, count: 4 }]);
    });

    it('decides what the income and spending filter finds, unlike the category kind', () => {
      expect(amounts({ scope: 'reports', countsAs: 'expense' })).toEqual([-700, -40]);
      expect(amounts({ scope: 'reports', kinds: ['expense'] })).toEqual([-40]);
      expect(amounts({ scope: 'plan', countsAs: 'income' })).toEqual([300]);
      // With every line in scope it is about the reports.
      expect(amounts({ countsAs: 'expense' })).toEqual([-700, -40]);
      expect(amounts({ countsAs: 'income' })).toEqual([]);
    });
  });

  it('of an amount of zero goes by its category, and is spending for a transfer or without one', () => {
    const kinds = ['expense', 'income', 'transfer'] as const;
    for (const kind of kinds) {
      const categoryId = addCategory(db, kind, { kind }).id;
      spend(0, { categoryId, notes: kind, excludeFromReports: false, excludeFromPlan: false });
    }
    spend(0, { notes: 'none' });
    const found = (filter: Partial<LedgerFilter>) =>
      ledgerLines(db, { scope: 'reports', ...filter }).map(({ notes }) => notes);
    for (const scope of ['reports', 'plan'] as const) {
      const lines = ledgerLines(db, { scope });
      expect(lines.map(({ notes, countsAs }) => [notes, countsAs])).toEqual([
        ['expense', 'expense'],
        ['income', 'income'],
        ['transfer', 'expense'],
        ['none', 'expense'],
      ]);
      expect(totalsOf(lines)).toMatchObject([{ income: 0, spending: 0, refunds: 0, count: 4 }]);
      expect(found({ scope, countsAs: 'expense' })).toEqual(['expense', 'transfer', 'none']);
      expect(found({ scope, countsAs: 'income' })).toEqual(['income']);
      expect(found({ scope, countsAs: 'expense', direction: 'out' })).toHaveLength(3);
      expect(found({ scope, direction: 'in' })).toEqual([]);
    }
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

  it('find each part of a split that has files, once', () => {
    const files = (transactionId: string, ...keys: string[]) =>
      db
        .insert(attachments)
        .values(
          keys.map((storageKey) => ({
            ...{ transactionId, storageKey, fileName: 'a.pdf', mimeType: 'application/pdf' },
            size: 1,
          })),
        )
        .run();
    files(spend(-1).id, 'a', 'b');
    spend(-2);
    files(spend(-7, { parts: [{ amount: -3 }, { amount: -4 }] }).id, 'c');
    expect(amounts({ hasFiles: true })).toEqual([-1, -3, -4]);
    expect(amounts({ hasFiles: false })).toEqual([-2]);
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
    expect(amounts({ kinds: ['expense'] })).toEqual([-1000, -2000]);
    expect(amounts({ kinds: ['income', 'expense'] })).toEqual([-1000, -2000, 3000]);
    expect(amounts({ kinds: ['transfer'] })).toEqual([]);
    expect(amounts({ reviewed: false })).toEqual([-1000, 3000]);
    expect(amounts({ flagged: true })).toEqual([3000]);
  });

  it('find what is left to review: lines not reviewed, or without a category', () => {
    const categoryId = addCategory(db, 'Food').id;
    spend(-1, { reviewed: true, categoryId });
    spend(-2, { reviewed: false, categoryId });
    spend(-3, { reviewed: true });
    const parts = [{ amount: -4, categoryId }, { amount: -5 }];
    spend(-9, { reviewed: true, parts });
    expect(amounts({ toReview: true })).toEqual([-2, -3, -5]);
    expect(amounts({ toReview: false })).toEqual([-1, -2, -3, -4, -5]);
  });

  it('find refunds, and spending without them', () => {
    const clothing = addCategory(db, 'Clothing').id;
    spend(-900, { categoryId: clothing });
    spend(400, { categoryId: clothing });
    spend(0, { categoryId: clothing });
    spend(500);
    expect(amounts({ direction: 'in' })).toEqual([400, 500]);
    expect(amounts({ countsAs: 'expense', direction: 'in' })).toEqual([400]);
    expect(amounts({ countsAs: 'expense', direction: 'out' })).toEqual([-900, 0]);
  });

  it('match nothing for an unknown id', () => {
    spend(-1);
    spend(-2, { categoryId: addCategory(db, 'Food').id });
    expect(amounts({ categoryIds: ['gone'] })).toEqual([]);
    expect(amounts({ categoryIds: ['gone'], exclude: ['categories'] })).toEqual([-1, -2]);
  });

  it('can leave accounts out', () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    spend(-1);
    spend(-2, { accountId: savings });
    expect(amounts({ accountIds: [savings], exclude: ['accounts'] })).toEqual([-1]);
  });

  it('search payee, notes and bank text without regard to case', () => {
    spend(-1, { payeeId: addPayee(db, 'Corner Grocer').id });
    spend(-2, { notes: 'for the corner shelf' });
    spend(-3, { originalDescription: 'CORNER 100% 42', parts: [{ amount: -3 }] });
    spend(-4, { notes: 'the corner desk', parts: [{ amount: -4 }] });
    spend(-5);
    expect(amounts({ text: 'Corner' })).toEqual([-1, -2, -3, -4]);
    expect(amounts({ text: '0% 4' })).toEqual([-3]);
    expect(amounts({ text: '' })).toHaveLength(5);
  });

  it('search French bank text with or without its accents', () => {
    spend(-1, { originalDescription: 'ÉPICERIE MONTRÉAL QC' });
    spend(-2, { payeeId: addPayee(db, 'Pâtisserie Noël').id });
    spend(-3, { notes: 'Reçu à garder' });
    expect(amounts({ text: 'épicerie' })).toEqual([-1]);
    expect(amounts({ text: 'epicerie montreal' })).toEqual([-1]);
    expect(amounts({ text: 'NOEL' })).toEqual([-2]);
    expect(amounts({ text: 'RECU A' })).toEqual([-3]);
  });

  it('take more ids than SQLite takes parameters', () => {
    const { id } = spend(-1, { payeeId: addPayee(db, 'Shop').id });
    const many = Array.from({ length: 40_000 }, (_, index) => `gone-${index}`);
    expect(amounts({ transactionIds: [...many, id] })).toEqual([-1]);
    expect(amounts({ accountIds: [...many, chequing], payeeIds: many })).toEqual([]);
    expect(amounts({ categoryIds: many, tagIds: many })).toEqual([]);
  });

  it('find the lines to recategorise, which the parts of a split are', () => {
    const [food, home] = [addCategory(db, 'Food').id, addCategory(db, 'Home').id];
    const parts = [
      { amount: -10, categoryId: food },
      { amount: -20, categoryId: home },
    ];
    const split = spend(-30, { parts });
    const plain = spend(-1, { categoryId: food });
    const ids = ledgerLines(db, { scope: 'all', categoryIds: [food] }).map(({ id }) => id);
    expect(ids).toHaveLength(2);
    expect(updateTransactions(db, ids, { categoryId: home }, 'manual').toSorted()).toEqual(
      [split.id, plain.id].toSorted(),
    );
    expect(amounts({ categoryIds: [home] }).toSorted()).toEqual([-1, -10, -20]);
  });

  it('find the parts of a split by the id of the split', () => {
    const split = spend(-30, { parts: [{ amount: -10 }, { amount: -20 }] });
    spend(-500);
    expect(amounts({ transactionIds: [split.id] })).toEqual([-10, -20]);
    expect(amounts({ transactionIds: [] }), 'no ids is no transactions').toEqual([]);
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

  it('never add two currencies together, and put the default currency first', () => {
    const dollars = addAccount(db, { name: 'US', currency: 'USD' }).id;
    spend(-250, { accountId: dollars });
    spend(-100);
    const { groups, totals } = sumByPeriod(ledgerLines(db, { scope: 'reports' }), 'month');
    expect(totals.map(({ currency, spending }) => [currency, spending])).toEqual([
      ['CAD', 100],
      ['USD', 250],
    ]);
    expect(groups.map(({ key, currency }) => [key, currency])).toEqual([
      ['2026-03', 'USD'],
      ['2026-03', 'CAD'],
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
    saveAnchor(db, { accountId: chequing, date, balance, source: 'manual' });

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

  it('of one account ignore the others and count pending rows', () => {
    const other = addAccount(db, { name: 'Other' }).id;
    anchor('2026-01-01', 1000);
    saveAnchor(db, { accountId: other, date: '2026-01-02', balance: 77, source: 'manual' });
    spend(-100, { status: 'pending' });
    spend(-5, { accountId: other });
    expect(accountBalance(db, chequing, '2026-03-31')).toBe(900);
    expect(accountBalance(db, other, '2026-03-31')).toBe(72);
  });

  it('add what was still pending to a balance the bank reported', () => {
    spend(-100, { date: '2026-03-08' });
    spend(-30, { date: '2026-03-09', status: 'pending' });
    saveAnchor(db, { accountId: chequing, date: '2026-03-10', balance: 5000, source: 'sync' });
    spend(-7, { date: '2026-03-11', status: 'pending' });
    expect(accountBalance(db, chequing, '2026-03-10')).toBe(4970);
    expect(accountBalance(db, chequing, '2026-03-11')).toBe(4963);
    expect(accountBalance(db, chequing, '2026-03-08'), 'worked out backwards').toBe(5000);
  });

  it('keep what is pending in one account out of the others', () => {
    const [other, third] = [addAccount(db, { name: 'Other' }).id, addAccount(db).id];
    const ids = [chequing, other, third];
    for (const [index, accountId] of ids.entries()) {
      const amount = -(10 ** index);
      spend(amount, { accountId, date: '2026-03-09', status: 'pending' });
      const balance = 1000 * (index + 1);
      saveAnchor(db, { accountId, date: '2026-03-10', balance, source: 'sync' });
    }
    const dates = ['2026-03-10'];
    const together = balancesOf(db, ids, dates);
    expect(ids.map((id) => together.get(id)?.[0]?.balance)).toEqual([999, 1990, 2900]);
    for (const id of ids) expect(together.get(id)).toEqual(balanceSeries(db, id, dates));
  });

  it('do not jump when a pending row clears after the bank reported its balance', () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 20) });
    const { id } = spend(-30, { date: '2026-03-09', status: 'pending' });
    const early = spend(-4, { date: '2026-03-09', status: 'pending' }).id;
    updateTransactions(db, [early], { status: 'cleared' }, 'import');
    saveAnchor(db, { accountId: chequing, date: '2026-03-10', balance: 5000, source: 'sync' });
    const balances = () =>
      ['2026-03-10', '2026-03-12'].map((day) => accountBalance(db, chequing, day));
    expect(balances(), 'the row that cleared that day is in the balance').toEqual([4970, 4970]);

    vi.setSystemTime(new Date(2026, 2, 12, 9));
    updateTransactions(db, [id], { status: 'cleared' }, 'import');
    expect(balances()).toEqual([4970, 4970]);
    saveAnchor(db, { accountId: chequing, date: '2026-03-12', balance: 4970, source: 'sync' });
    expect(balances(), 'the new balance has it').toEqual([4970, 4970]);
  });

  it('do not take a row off again that the bank had already counted', () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 12, 9) });
    const { id } = spend(-2500, { date: '2026-03-09', status: 'pending' });
    saveAnchor(db, { accountId: chequing, date: '2026-03-11', balance: 17500, source: 'sync' });
    updateTransactions(db, [id], { status: 'cleared', clearedAt: '2026-03-11' }, 'import');
    const balance = () => accountBalance(db, chequing, '2026-03-12');
    expect(balance()).toBe(17500);
    updateTransactions(db, [id], { status: 'pending' }, 'manual');
    updateTransactions(db, [id], { status: 'cleared' }, 'manual');
    expect(balance(), 'after a mistake is put right').toBe(17500);
  });

  it('do not shift when a row that was never pending is marked so by mistake', () => {
    const { id } = spend(-2500, { date: '2026-03-09' });
    saveAnchor(db, { accountId: chequing, date: '2026-03-11', balance: 17500, source: 'sync' });
    updateTransactions(db, [id], { status: 'pending' }, 'manual');
    expect(accountBalance(db, chequing, '2026-03-12')).toBe(15000);
    updateTransactions(db, [id], { status: 'cleared' }, 'manual');
    expect(accountBalance(db, chequing, '2026-03-12')).toBe(17500);
  });

  it('replace the anchor of the same day', () => {
    anchor('2026-03-01', 100);
    saveAnchor(db, { accountId: chequing, date: '2026-03-01', balance: 200, source: 'import' });
    expect(accountBalance(db, chequing, '2026-03-01')).toBe(200);
  });

  it('count expenses entered on the day of the opening balance', () => {
    setOpeningBalance(db, chequing, '2026-03-10', 10000);
    spend(-250, { date: '2026-03-10' });
    expect(accountBalance(db, chequing, '2026-03-10')).toBe(9750);
    setOpeningBalance(db, chequing, '2026-03-05', 8000);
    expect(accountBalance(db, chequing, '2026-03-10'), 'corrected, not added').toBe(7750);
    expect(accountBalance(db, chequing, '2026-03-04')).toBe(8000);
  });

  it('keep a balance already known for the day before an opening balance', () => {
    anchor('2026-03-09', 100);
    expect(() => setOpeningBalance(db, chequing, '2026-03-10', 5)).toThrow(/Mar 9, 2026/);
    expect(accountBalance(db, chequing, '2026-03-09')).toBe(100);
    setOpeningBalance(db, chequing, '2026-03-10', 5, { replace: true });
    expect(accountBalance(db, chequing, '2026-03-09')).toBe(5);
    setOpeningBalance(db, chequing, '2026-03-10', 6);
    expect(accountBalance(db, chequing, '2026-03-09'), 'an opening balance is its own').toBe(6);
  });

  it('of several accounts come from one read, each from its own records', () => {
    const [bank, empty, unasked] = ['Bank', 'Empty', 'Unasked'].map(
      (name) => addAccount(db, { name }).id,
    ) as [string, string, string];
    anchor('2026-03-02', 1000);
    spend(-100, { status: 'pending' });
    spend(-30, { date: '2026-02-01' });
    // A balance from a bank leaves out what is pending.
    saveAnchor(db, { accountId: bank, date: '2026-03-10', balance: 500, source: 'sync' });
    spend(-7, { accountId: bank, status: 'pending' });
    spend(-9, { accountId: unasked });

    const balances = readBalances(db, [bank, chequing, empty]);
    expect([...balances.keys()]).toEqual([bank, chequing, empty]);
    const on = (id: string, day: string) => balances.get(id)?.on(day);
    expect(['2026-01-31', '2026-02-01', '2026-03-10'].map((day) => on(chequing, day))).toEqual([
      null,
      1000,
      900,
    ]);
    expect(on(bank, '2026-03-10')).toBe(493);
    expect(on(empty, '2026-03-10')).toBe(0);
    expect([...balances.values()].map(({ since }) => since)).toEqual([
      '2026-03-10',
      '2026-02-01',
      null,
    ]);
    expect(readBalances(db, []).size).toBe(0);
  });

  it('can be told as a bank counts them, with movements that are still to come', () => {
    const bank = addAccount(db, { name: 'Bank' }).id;
    expect(postedBalance(db, bank, '2026-03-10')).toBeNull();
    spend(-7, { accountId: bank, date: '2026-03-01', status: 'pending' });
    expect(postedBalance(db, bank, '2026-03-10')).toBe(0);
    saveAnchor(db, { accountId: bank, date: '2026-03-05', balance: 500, source: 'import' });
    spend(-20, { accountId: bank, date: '2026-03-08' });
    expect(postedBalance(db, bank, '2026-03-10')).toBe(480);
    expect(accountBalance(db, bank, '2026-03-10')).toBe(473);
    const coming = (date: string, amount: number, rest = {}) => ({
      ...{ date, amount, status: 'cleared' as const, clearedAt: null, ...rest },
    });
    const later = [coming('2026-03-09', -100), coming('2026-03-11', -1000)];
    // What the balance of the bank already has does not count again.
    expect(postedBalance(db, bank, '2026-03-10', [...later, coming('2026-03-04', -3)])).toBe(380);
    // Made before that balance, and posted after it.
    const posted = coming('2026-03-04', -3, { clearedAt: '2026-03-06' });
    expect(postedBalance(db, bank, '2026-03-10', [posted])).toBe(477);
    const pending = coming('2026-03-09', -3, { status: 'pending' });
    expect(postedBalance(db, bank, '2026-03-10', [pending])).toBe(480);
  });

  it('can be asked for in any order', () => {
    anchor('2026-01-01', 0);
    spend(-1, { date: '2026-01-02' });
    spend(-20, { date: '2026-01-04' });
    const dates = ['2026-01-05', '2026-01-02', '2026-01-04', '2026-01-03'];
    const balances = balanceSeries(db, chequing, dates).map((point) => point.balance);
    expect(balances).toEqual([-21, -1, -21, -1]);
  });
});
