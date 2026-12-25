import { and, eq, isNull, sql } from 'drizzle-orm';
import { iconNames } from 'lucide-react/dynamic';
import { describe, expect, it } from 'vitest';
import { accountBalance, ledgerLines } from '../../server/lib/ledger.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { addDays, periodOf, periodsIn } from '../../shared/dates.ts';
import type { Db } from '../client.ts';
import { addDefaultCategories } from '../default-categories.ts';
import {
  accountBalanceAnchors,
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

/** Every row the seed makes, in the order it was added and with ids that compare between databases. */
function contents(from: Db) {
  const tables = [
    accounts,
    accountBalanceAnchors,
    categories,
    tags,
    payees,
    transactions,
    transactionTags,
    transactionExternalIds,
    transfers,
  ];
  const ids = new Map<string, string>();
  const rows = tables.map((table) => from.select().from(table).orderBy(sql`rowid`).all());
  const text = JSON.stringify(rows, (key, value) =>
    key === 'createdAt' || key === 'updatedAt' ? undefined : value,
  ).replaceAll(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id ${ids.size}`);
    return ids.get(id) ?? '';
  });
  return JSON.parse(text);
}

const accountRows = db.select().from(accounts).all();
const accountOf = new Map(accountRows.map((row) => [row.id, row]));
const categoryName = new Map(
  db
    .select()
    .from(categories)
    .all()
    .map((row) => [row.id, row.name]),
);
const lines = ledgerLines(db, { scope: 'all' });
const nameOf = (line: { categoryId: string | null }) => categoryName.get(line.categoryId ?? '');

/** Pairs that F10 would suggest linking: opposite amounts on two accounts within five days. */
function suggestedPairs(from: Db) {
  const linked = new Set(
    from
      .select()
      .from(transfers)
      .all()
      .flatMap((link) => [link.outTransactionId, link.inTransactionId]),
  );
  const rows = from
    .select()
    .from(transactions)
    .where(isNull(transactions.parentId))
    .all()
    .filter((row) => !linked.has(row.id));
  return rows
    .filter((row) => row.amount > 0)
    .flatMap((into) =>
      rows
        .filter(
          (out) =>
            out.amount === -into.amount &&
            out.accountId !== into.accountId &&
            out.date >= addDays(into.date, -5) &&
            out.date <= addDays(into.date, 5),
        )
        .map((out) => ({ out, into })),
    );
}

describe('demo data', () => {
  it.each([today, '2027-03-01', '2028-02-29'])(
    'is the same size whatever day it is made, such as %s',
    (day) => {
      const other = day === today ? db : seeded(day);
      const count = other.select().from(transactions).all().length;
      expect(count).toBeGreaterThan(4500);
      expect(count).toBeLessThan(5500);
      const dates = other
        .select({ date: transactions.date })
        .from(transactions)
        .orderBy(transactions.date)
        .all()
        .map((row) => row.date);
      expect(dates.filter((date) => date > day)).toEqual([]);
      const months = periodsIn({ from: dates[0] ?? '', to: day }, 'month');
      expect(months).toHaveLength(25);
      expect([...new Set(dates.map((date) => periodOf(date, 'month')))]).toEqual(months);

      const pairs = suggestedPairs(other);
      expect(pairs).toHaveLength(2);
      for (const { out, into } of pairs) {
        expect([out.categoryId, into.categoryId]).toEqual([null, null]);
        expect(out.date > addDays(day, -30) && out.date <= into.date).toBe(true);
      }
    },
  );

  it('is identical when made twice on one day', () => {
    expect(contents(seeded(today))).toEqual(contents(db));
  });

  it('has the accounts, tags and payees the other seed modules build on', () => {
    const rows = accountRows;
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
    expect(names).toBeLessThanOrEqual(100);
  });

  it('keeps every account at a believable balance on every day', () => {
    for (const account of accountRows) {
      const own = db
        .select()
        .from(transactions)
        .where(and(eq(transactions.accountId, account.id), isNull(transactions.parentId)))
        .all();
      const start = addDays(own.map((row) => row.date).toSorted()[0] ?? '', -1);
      let balance = accountBalance(db, account.id, start) ?? 0;
      const [low, high] =
        account.kind === 'cash' ? [0, 6_000_000] : [-(account.creditLimit ?? 3_000_000), 0];
      for (let day = start; day <= today; day = addDays(day, 1)) {
        for (const row of own) if (row.date === day) balance += row.amount;
        expect(balance, `${account.name} on ${day}`).toBeGreaterThanOrEqual(low);
        expect(balance, `${account.name} on ${day}`).toBeLessThanOrEqual(high);
      }
      expect(accountBalance(db, account.id, today)).toBe(balance);
    }
  });

  it('has months that differ but stay believable', () => {
    const cad = lines.filter((line) => line.currency === 'CAD' && line.inReports);
    const months = [...new Set(cad.map((line) => periodOf(line.date, 'month')))].slice(0, -1);
    const totals = (countsAs: string) =>
      months.map((month) =>
        cad
          .filter((line) => line.countsAs === countsAs && periodOf(line.date, 'month') === month)
          .reduce((sum, line) => sum + Math.abs(line.amount), 0),
      );
    for (const total of totals('income')) {
      expect(total).toBeGreaterThan(900_000);
      expect(total).toBeLessThan(1_400_000);
    }
    const spending = totals('expense');
    expect(new Set(spending).size).toBe(months.length);
    for (const total of spending) {
      expect(total).toBeGreaterThan(600_000);
      expect(total).toBeLessThan(1_400_000);
    }
  });

  it('follows the seasons, and raises the rent and pay once a year', () => {
    const monthsOf = (name: string) =>
      new Set(lines.filter((line) => nameOf(line) === name).map((line) => line.date.slice(5, 7)));
    expect([...monthsOf('Snow sports')].filter((month) => month > '03' && month < '12')).toEqual(
      [],
    );
    expect([...monthsOf('Camping')].filter((month) => month < '05' || month > '09')).toEqual([]);
    const heating = lines.filter((line) => nameOf(line) === 'Heating');
    const inMonths = (...months: string[]) =>
      heating.filter((line) => months.includes(line.date.slice(5, 7))).map((line) => -line.amount);
    expect(Math.min(...inMonths('12', '01', '02'))).toBeGreaterThan(
      2 * Math.max(...inMonths('06', '07', '08')),
    );
    for (const name of ['Rent', 'Pay']) {
      const bySource = Map.groupBy(
        lines.filter((line) => nameOf(line) === name),
        (line) => line.payeeName,
      );
      for (const all of bySource.values()) {
        const amounts = all.map((line) => Math.abs(line.amount));
        expect(new Set(amounts).size).toBe(3);
        expect(amounts).toEqual(amounts.toSorted((a, b) => a - b));
      }
    }
  });

  it('refunds only what was bought before at the same place', () => {
    const refunds = lines.filter(
      (line) => line.amount > 0 && line.kind === 'expense' && line.parentId === null,
    );
    expect(refunds.length).toBeGreaterThan(10);
    expect(new Set(refunds.map((line) => line.payeeId)).size).toBeGreaterThan(1);
    const unexplained = refunds.filter(
      (refund) =>
        !lines.some(
          (line) =>
            line.payeeId === refund.payeeId &&
            line.accountId === refund.accountId &&
            line.date < refund.date &&
            -line.amount >= refund.amount,
        ),
    );
    expect(unexplained).toEqual([]);
  });

  it('gives a payee a default category only when it has one use', () => {
    for (const payee of db.select().from(payees).all()) {
      const uses = new Set(
        lines.filter((line) => line.payeeId === payee.id && line.categoryId).map(nameOf),
      );
      if (uses.size > 1) expect(payee.defaultCategoryId, payee.name).toBeNull();
      if (uses.size === 1 && payee.defaultCategoryId) {
        expect(uses).toContain(categoryName.get(payee.defaultCategoryId));
      }
    }
  });

  it('puts everyday tags on purchases they suit', () => {
    const uses = (name: string) => {
      const tag = db.select().from(tags).where(eq(tags.name, name)).get();
      return new Set(lines.filter((line) => line.tagIds.includes(tag?.id ?? '')).map(nameOf));
    };
    const suits = (name: string, ...allowed: (string | undefined)[]) => {
      const used = [...uses(name)].filter((category) => category !== undefined);
      expect(used.length, name).toBeGreaterThan(0);
      expect(used.filter((category) => !allowed.includes(category))).toEqual([]);
    };
    suits('Home office', 'Everyday supplies', 'Gadgets', 'Books and magazines');
    suits('Birthdays', 'Presents', 'Dining');
    suits('Kids', 'School', 'Clubs and lessons', 'Clothes and shoes', 'Books and magazines');
    suits('Cottage', 'Camping', 'Fuel', 'Groceries');
    suits('One-off', 'Car upkeep', 'Eyes', 'Teeth', 'Furnishings');
  });

  it('has purchases directly in a category that has others under it', () => {
    const parents = new Set(
      db
        .select()
        .from(categories)
        .all()
        .map(({ parentId }) => parentId),
    );
    const direct = lines.filter(({ categoryId }) => categoryId && parents.has(categoryId));
    expect(direct.map(nameOf)).toEqual(
      expect.arrayContaining(['Giving', 'Food and drink', 'Kids and pets', 'Trips', 'Outdoors']),
    );
  });

  it('has ordinary purchases that were excluded by hand', () => {
    const excluded = lines.filter((line) => line.kind === 'expense' && !line.inReports);
    expect(excluded.filter((line) => line.parentId === null)).toHaveLength(2);
    for (const { id } of excluded) {
      const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
      expect(row?.manualFields).toContain('excludeFromReports');
      expect(row?.derivedExclusions).toEqual([]);
    }
  });

  it('has splits that add up to their parent', () => {
    const wrong = db.all(sql`
      select p.id from transactions p join transactions c on c.parent_id = p.id
      group by p.id having sum(c.amount) <> p.amount`);
    expect(wrong).toEqual([]);
    const parts = db.select().from(transactions).where(sql`parent_id is not null`).all();
    expect(parts.length).toBeGreaterThan(40);

    expect(new Set(parts.map((part) => part.payeeId)).size).toBeGreaterThan(2);
    const sets = Map.groupBy(parts, (part) => part.parentId ?? '');
    const kinds = [...sets.values()].map((set) => set.map(nameOf).toSorted().join());
    expect(new Set(kinds).size).toBeGreaterThan(3);
    expect(parts.filter((part) => part.notes).length).toBeGreaterThan(2);
    expect(parts.filter((part) => part.excludeFromReports).length).toBeGreaterThan(0);
    expect(parts.filter((part) => part.amount > 0).length).toBeGreaterThan(0);
    const tagged = new Set(
      db
        .select()
        .from(transactionTags)
        .all()
        .map((row) => row.transactionId),
    );
    expect(parts.filter((part) => tagged.has(part.id)).length).toBeGreaterThan(2);
  });

  it('links transfers as opposite sides that no report counts', () => {
    const all = new Map(
      db
        .select()
        .from(transactions)
        .all()
        .map((row) => [row.id, row]),
    );
    const links = db.select().from(transfers).all();
    expect(links.length).toBeGreaterThan(90);
    for (const link of links) {
      const [out, into] = [all.get(link.outTransactionId), all.get(link.inTransactionId)];
      if (!out || !into) throw new Error('A transfer is missing a side');
      expect(out.amount).toBeLessThan(0);
      if (accountOf.get(out.accountId)?.currency === accountOf.get(into.accountId)?.currency) {
        expect(into.amount).toBe(-out.amount);
      }
    }
    const linked = new Set(links.flatMap((link) => [link.outTransactionId, link.inTransactionId]));
    const moved = lines.filter((line) => line.kind === 'transfer');
    expect(moved.filter((line) => !linked.has(line.id))).toEqual([]);
    expect(moved.filter((line) => line.inPlan || line.inReports)).toEqual([]);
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
    expect(
      lines.filter((line) => line.status === 'pending' && line.date < addDays(today, -7)),
    ).toEqual([]);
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
