import { eq, isNull, sql } from 'drizzle-orm';
import { iconNames } from 'lucide-react/dynamic';
import { describe, expect, it } from 'vitest';
import { accountBalance, ledgerLines } from '../../server/lib/ledger.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { addDays, periodOf, periodsIn } from '../../shared/dates.ts';
import type { Db } from '../client.ts';
import { addDefaultCategories } from '../default-categories.ts';
import {
  accounts,
  categories,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../schema/index.ts';
import { seedBase } from './base.ts';
import { randomFor } from './index.ts';

function seeded(today: string) {
  const db = createTestDb();
  seedBase({ db, today, random: randomFor('base') });
  return db;
}
const today = '2026-12-24';
const db = seeded(today);

const summary = (from: Db) =>
  from
    .select({ date: transactions.date, amount: transactions.amount, payee: payees.name })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .orderBy(transactions.date, transactions.amount, payees.name)
    .all();

describe('demo data', () => {
  it.each([today, '2027-03-01', '2028-02-29'])(
    'is the same size whatever day it is made, such as %s',
    (day) => {
      const other = day === today ? db : seeded(day);
      const count = other.select().from(transactions).all().length;
      expect(count).toBeGreaterThan(4500);
      expect(count).toBeLessThan(5500);
      const dates = summary(other).map((row) => row.date);
      expect(dates.filter((date) => date > day)).toEqual([]);
      const months = periodsIn({ from: dates[0] ?? '', to: day }, 'month');
      expect(months).toHaveLength(25);
      expect([...new Set(dates.map((date) => periodOf(date, 'month')))]).toEqual(months);
    },
  );

  it('is identical when made twice on one day', () => {
    expect(summary(seeded(today))).toEqual(summary(db));
  });

  it('has the accounts, tags and payees the other seed modules build on', () => {
    const rows = db.select().from(accounts).all();
    expect(rows.map((row) => row.type).toSorted()).toEqual([
      'chequing',
      'chequing',
      'chequing',
      'credit_card',
      'credit_card',
      'loan',
      'savings',
    ]);
    expect(rows.filter((row) => row.currency === 'USD')).toHaveLength(1);
    expect(db.select().from(tags).all()).toHaveLength(10);
    const names = db.select().from(payees).all().length;
    expect(names).toBeGreaterThan(70);
    expect(names).toBeLessThan(100);
  });

  it('keeps every account at a believable balance', () => {
    for (const account of db.select().from(accounts).all()) {
      for (let day = addDays(today, -700); day <= today; day = addDays(day, 7)) {
        const balance = accountBalance(db, account.id, day) ?? 0;
        const [low, high] = account.kind === 'cash' ? [0, 6_000_000] : [-3_000_000, 0];
        expect(balance, `${account.name} on ${day}`).toBeGreaterThanOrEqual(low);
        expect(balance, `${account.name} on ${day}`).toBeLessThanOrEqual(high);
      }
    }
  });

  it('has splits that add up to their parent', () => {
    const wrong = db.all(sql`
      select p.id from transactions p join transactions c on c.parent_id = p.id
      group by p.id having sum(c.amount) <> p.amount`);
    expect(wrong).toEqual([]);
    const parts = db.select().from(transactions).where(sql`parent_id is not null`).all();
    expect(parts.length).toBeGreaterThan(40);
  });

  it('links transfers as opposite sides that no report counts', () => {
    const all = new Map(
      db
        .select()
        .from(transactions)
        .all()
        .map((row) => [row.id, row]),
    );
    const currency = new Map(
      db
        .select()
        .from(accounts)
        .all()
        .map((row) => [row.id, row.currency]),
    );
    const links = db.select().from(transfers).all();
    expect(links.length).toBeGreaterThan(90);
    for (const link of links) {
      const [out, into] = [all.get(link.outTransactionId), all.get(link.inTransactionId)];
      if (!out || !into) throw new Error('A transfer is missing a side');
      expect(out.amount).toBeLessThan(0);
      if (currency.get(out.accountId) === currency.get(into.accountId)) {
        expect(into.amount).toBe(-out.amount);
      }
    }
    const reported = ledgerLines(db, { scope: 'reports' });
    expect(reported.filter((line) => line.kind === 'transfer')).toEqual([]);
  });

  it('marks what the household set by hand and keeps the bank ids of card purchases', () => {
    const all = db.select().from(transactions).all();
    const categorised = all.filter((row) => row.categorySource === 'manual');
    expect(categorised.length).toBeGreaterThan(500);
    expect(categorised.every((row) => row.manualFields.includes('category'))).toBe(true);
    expect(all.filter((row) => row.notes).every((row) => row.manualFields.includes('notes'))).toBe(
      true,
    );
    const known = new Set(
      db
        .select()
        .from(transactionExternalIds)
        .all()
        .map((r) => r.transactionId),
    );
    const cards = db.select().from(accounts).where(eq(accounts.kind, 'credit')).all();
    const purchases = all.filter(
      (row) => row.parentId === null && cards.some((card) => card.id === row.accountId),
    );
    expect(purchases.filter((row) => !known.has(row.id))).toEqual([]);
  });

  it('has every state the screens must show', () => {
    const recent = ledgerLines(db, { scope: 'reports', from: addDays(today, -60) });
    const some = (test: (line: (typeof recent)[number]) => boolean) => recent.filter(test).length;
    expect(some((line) => line.status === 'pending')).toBeGreaterThan(0);
    expect(some((line) => !line.reviewed)).toBeGreaterThan(0);
    expect(some((line) => line.categoryId === null)).toBeGreaterThan(0);
    expect(some((line) => line.parentId !== null)).toBeGreaterThan(0);
    expect(some((line) => line.countsAs === 'expense' && line.amount > 0)).toBeGreaterThan(0);
    expect(some((line) => line.tagIds.length > 1)).toBeGreaterThan(0);
    expect(some((line) => line.currency === 'USD')).toBeGreaterThan(0);
    expect(db.select().from(transactionTags).all().length).toBeGreaterThan(60);
  });
});

describe('default categories', () => {
  const rows = db.select().from(categories).all();
  const roots = db.select().from(categories).where(isNull(categories.parentId)).all();

  it('form a short tree with the system categories in it', () => {
    const own = rows.filter((row) => row.systemKey === null);
    expect(roots.filter((row) => row.systemKey === null)).toHaveLength(12);
    expect(own.length).toBeGreaterThan(60);
    expect(own.length).toBeLessThan(80);
    expect(rows.map((row) => row.systemKey).filter(Boolean)).toEqual([
      'transfer',
      'card_payment',
      'balance_adjustment',
    ]);
  });

  it('are added only to a database that has none', () => {
    const fresh = createTestDb();
    addDefaultCategories(fresh);
    fresh.delete(categories).where(eq(categories.name, 'Teeth')).run();
    addDefaultCategories(fresh);
    expect(fresh.select().from(categories).all()).toHaveLength(rows.length - 1);
  });

  it('use icons that exist', () => {
    const known: readonly string[] = iconNames;
    expect(rows.map((row) => row.icon).filter((icon) => icon && !known.includes(icon))).toEqual([]);
  });

  it('are used by the demo transactions, apart from a few', () => {
    const used = new Set(ledgerLines(db, { scope: 'all' }).flatMap((line) => line.categoryPath));
    expect(rows.filter((row) => !used.has(row.id)).length).toBeLessThan(15);
  });
});
