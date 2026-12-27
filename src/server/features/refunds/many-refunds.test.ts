import { and, eq, gt, isNull, not } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  accounts,
  payees,
  expectedRefunds as refunds,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays, daysInRange } from '../../../shared/dates.ts';
import { foldText } from '../../../shared/names.ts';
import { mostFound } from '../../../shared/refunds.ts';
import { addAccount, addCategory, addTransaction, createTestDb } from '../../lib/testing.ts';
import { fillLedger } from '../../lib/testing-ledger.ts';
import { fillPlans } from '../../lib/testing-plans.ts';
import { creditFields, isRefundCredit, listExpected, listRefunds } from './read.ts';
import { findCredits, transfersAmong } from './suggest.ts';

/** On many made-up records, against the plain way to the same answer, which reads everything there is. */
const db = createTestDb();
beforeAll(() => {
  fillLedger(db, 6000);
  fillPlans(db, 30);
});

describe('searching credits', () => {
  /** Every credit there is that could be a refund, with the text that is searched. */
  const readAll = () =>
    db
      .select({
        credit: creditFields(payees),
        currency: accounts.currency,
        notes: transactions.notes,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(payees, eq(payees.id, transactions.payeeId))
      .where(
        and(
          gt(transactions.amount, 0),
          isNull(transactions.parentId),
          isNull(transactions.deletedAt),
          isNull(transactions.recurringOccurrenceId),
          not(isRefundCredit),
        ),
      )
      .all();
  const apart = (a: string, b: string) => Math.abs(daysInRange({ from: a, to: b }) - 1);

  it('finds the closest that are no transfers, however many of those are closer', () => {
    const all = readAll();
    const moved = transfersAmong(
      db,
      all.map(({ credit }) => credit),
    );
    const some = db
      .select({ id: refunds.id, day: refunds.expectedDate, currency: accounts.currency })
      .from(refunds)
      .innerJoin(accounts, eq(accounts.id, refunds.accountId))
      .limit(12)
      .all();
    const seen = { full: 0, short: 0, passed: 0 };
    for (const { id, day, currency } of some) {
      for (const text of ['e', 'épicerie', 'Shop 7', 'POS 12', 'robin', 'receipt', 'nothing']) {
        const near = all
          .filter((row) => row.currency === currency)
          .filter(({ credit, notes }) =>
            [credit.payeeName, credit.originalDescription, notes].some((words) =>
              foldText(words ?? '').includes(foldText(text)),
            ),
          )
          .map(({ credit }) => credit)
          .toSorted((a, b) => apart(a.date, day) - apart(b.date, day) || (a.id < b.id ? -1 : 1));
        const expected = near.filter((credit) => !moved.has(credit.id)).slice(0, mostFound);
        expect(findCredits(db, id, text), `${text} for ${id}`).toEqual(expected);
        if (expected.length === mostFound) {
          seen.full += 1;
          const last = expected.at(-1)?.id;
          seen.passed += near.findIndex((credit) => credit.id === last) + 1 - mostFound;
        } else if (expected.length > 0) seen.short += 1;
      }
    }
    expect(Object.values(seen).every((count) => count > 5)).toBe(true);
  });

  it('goes on after the nearest 40 when more than 20 of those are transfers', () => {
    const db = createTestDb();
    const { id: accountId } = addAccount(db);
    const { id: moves } = addCategory(db, 'Moves', { kind: 'transfer' });
    const expectedDate = '2026-03-10';
    const refund = { accountId, amount: 100, expectedDate };
    const { id } = db.insert(refunds).values(refund).returning().get();
    // One a day, of which three in five are transfers.
    const credits = Array.from({ length: 100 }, (_, nth) => {
      const isMoved = nth % 5 < 3;
      const { id } = addTransaction(db, {
        ...{ accountId, amount: 100, notes: 'Ferry', date: addDays(expectedDate, nth) },
        categoryId: isMoved ? moves : null,
      });
      return { id, isMoved };
    });
    expect(credits.slice(0, 2 * mostFound).filter(({ isMoved }) => isMoved)).toHaveLength(24);
    const free = credits.filter(({ isMoved }) => !isMoved).map(({ id }) => id);
    expect(findCredits(db, id, 'ferry').map(({ id }) => id)).toEqual(free.slice(0, mostFound));
  });
});

describe('what is still expected', () => {
  it('is the same as among all refunds', () => {
    for (const on of ['2022-12-31', '2025-01-15', '2027-01-01']) {
      const all = listRefunds(db, on).refunds;
      const expected = all.filter(({ status }) => status === 'expected');
      expect(listExpected(db, on)).toEqual(expected);
      expect(expected.length).toBeGreaterThan(20);
      expect(all.length).toBeGreaterThan(expected.length + 100);
    }
  });

  it('takes no look at the credits of those that arrived', () => {
    const prepare = vi.spyOn(db.$client, 'prepare');
    listExpected(db, '2025-01-15');
    const count = prepare.mock.calls.length;
    prepare.mockRestore();
    expect(count).toBe(1);
  });
});
