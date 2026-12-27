import { and, eq, gte, isNull, lte, ne, not, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  transactions,
  transferRejections,
  transfers,
} from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import {
  type CandidateQuery,
  suggestedWithin,
  type TransferCandidate,
  type TransferSuggestions,
} from '../../../shared/transfers.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { isRefundCredit } from '../refunds/read.ts';

/** The most suggestions one answer holds. */
const mostAtOnce = 100;
const mostCandidates = 5;
/** Someone who looks for the other side of one transaction gets more than what is suggested. */
const candidatesWithin = 30;

const parent = alias(transactions, 'parent');
/** Not deleted, not split, not empty and not a refund the owner waited for. Whether it is linked is not known yet. */
const canBeSide = and(
  isNull(transactions.deletedAt),
  isNull(parent.deletedAt),
  ne(transactions.amount, 0),
  not(isRefundCredit),
  sql`not exists (select 1 from ${transactions} as part where part.parent_id = ${transactions.id})`,
);

/** What is shown of these lines. */
const readSides = (db: Db, where: SQL | undefined) =>
  db
    .select({
      id: transactions.id,
      transactionId: sql<string>`coalesce(${transactions.parentId}, ${transactions.id})`,
      accountId: transactions.accountId,
      date: transactions.date,
      amount: transactions.amount,
      name: sql<
        string | null
      >`coalesce(${payees.name}, ${parent.originalDescription}, ${transactions.originalDescription})`,
      categoryId: transactions.categoryId,
    })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .leftJoin(payees, eq(payees.id, sql`coalesce(${parent.payeeId}, ${transactions.payeeId})`))
    .where(where);

/** The lines of which the other side is not deleted either. */
function readLinkedIds(db: Db): Set<string> {
  const isLive = (id: typeof transfers.outTransactionId | typeof transfers.inTransactionId) =>
    sql`exists (select 1 from ${transactions} as side left join ${transactions} as whole on whole.id = side.parent_id where side.id = ${id} and side.deleted_at is null and whole.deleted_at is null)`;
  const { outTransactionId, inTransactionId } = transfers;
  const rows = db
    .select({ out: outTransactionId, into: inTransactionId })
    .from(transfers)
    .where(and(isLive(outTransactionId), isLive(inTransactionId)))
    .all();
  return new Set(rows.flatMap(({ out, into }) => [out, into]));
}

/** By line, those that do not belong to it. */
function readRejected(db: Db, where?: SQL): Map<string, Set<string>> {
  const rejected = new Map<string, Set<string>>();
  const add = (id: string, other: string) =>
    rejected.set(id, (rejected.get(id) ?? new Set()).add(other));
  for (const pair of db.select().from(transferRejections).where(where).all()) {
    add(pair.outTransactionId, pair.inTransactionId);
    add(pair.inTransactionId, pair.outTransactionId);
  }
  return rejected;
}

/** A line that is looked for another side, with only what that takes, as there are many. */
interface FreeLine {
  id: string;
  accountId: string;
  date: string;
  /** Counted from some day on. */
  day: number;
  amount: number;
  currency: string;
}

/** Those that are not linked, and that the owner did not say are something else, the oldest first. */
function readFree(db: Db): FreeLine[] {
  const tree = readCategoryTree(db);
  const linked = readLinkedIds(db);
  const { id, accountId, date, amount, categoryId, manualFields } = transactions;
  const transferIds = [...tree.keys()].filter((category) => isTransfer(tree, category));
  return db
    .select({
      ...{ id, accountId, date, amount, currency: accounts.currency },
      day: sql<number>`cast(julianday(${date}) as integer)`,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(
      and(
        canBeSide,
        or(
          isNull(categoryId),
          inIds(categoryId, transferIds),
          sql`not exists (select 1 from json_each(${manualFields}) where value = 'category')`,
        ),
        // Most amounts have no opposite, which the database finds out much faster.
        sql`-${amount} in (select other.amount from ${transactions} as other where other.deleted_at is null)`,
      ),
    )
    .all()
    .filter((line) => !linked.has(line.id))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Pairs that look like the two sides of one move: opposite amounts in one currency, in different
 * accounts, a few days apart at most. Left out are lines the owner gave another category than a
 * transfer by hand, and pairs they turned down. Two currencies are never suggested, because no
 * exchange rate is known; the owner can link those.
 *
 * Each line is in one pair at most. The nearest days are paired first, whichever side came first. Of
 * those that are equally near, the older line goes first, on both sides. That is the one with the
 * lower id, because ids are made in the order of time.
 */
export function suggestTransfers(db: Db): TransferSuggestions {
  const rejected = readRejected(db);
  /** Those with one amount in one currency, as only these are ever compared. */
  const alike = Map.groupBy(readFree(db), ({ currency, amount }) => currency + Math.abs(amount));
  const pairs = [...alike.values()].flatMap((lines) => pairUp(lines, rejected));
  const place = ({ out, into }: Pair) => `${into.date} ${out.date} ${out.id}`;
  pairs.sort((a, b) => (place(a) < place(b) ? 1 : -1));

  const shown = pairs.slice(0, mostAtOnce);
  const ids = shown.flatMap(({ out, into }) => [out.id, into.id]);
  const sides = new Map(
    readSides(db, inIds(transactions.id, ids))
      .all()
      .map((side) => [side.id, side]),
  );
  const items = shown.flatMap(({ out, into }) => {
    const [from, to] = [sides.get(out.id), sides.get(into.id)];
    return from && to ? [{ out: from, in: to }] : [];
  });
  return { count: pairs.length, items };
}

interface Pair {
  out: FreeLine;
  into: FreeLine;
}

/** Pairs lines of one amount and currency, that come with the oldest first. */
function pairUp(lines: FreeLine[], rejected: Map<string, Set<string>>): Pair[] {
  const incoming = Map.groupBy(
    lines.filter(({ amount }) => amount > 0),
    ({ day }) => day,
  );
  const taken = new Set<FreeLine>();
  const fits = (out: FreeLine) => (into: FreeLine) =>
    !taken.has(into) && into.accountId !== out.accountId && !rejected.get(out.id)?.has(into.id);
  const oldestOn = (day: number, out: FreeLine) => incoming.get(day)?.find(fits(out));

  const pairs: Pair[] = [];
  let waiting = incoming.size > 0 ? lines.filter(({ amount }) => amount < 0) : [];
  for (let gap = 0; gap <= suggestedWithin; gap += 1) {
    waiting = waiting.filter((out) => {
      const [before, after] = [oldestOn(out.day - gap, out), oldestOn(out.day + gap, out)];
      const into = before && after ? (before.id < after.id ? before : after) : (before ?? after);
      if (!into) return true;
      taken.add(into);
      pairs.push({ out, into });
      return false;
    });
  }
  return pairs;
}

/** What to show of `findSides` to someone who looks for the other side. */
export const findCandidates = (db: Db, query: CandidateQuery): TransferCandidate[] =>
  findSides(db, query, candidatesWithin).slice(0, mostCandidates);

/**
 * Everything in one account that could be the other side of this amount, the nearest day first, at most
 * `days` away. Between two currencies that is a guess: money the other way, worth between half and double
 * the figure, in the days in which a transfer is suggested.
 */
export function findSides(
  db: Db,
  { accountId, ownAccountId, amount, date, lineId }: CandidateQuery,
  days: number,
): TransferCandidate[] {
  const currencyOf = (id: string) =>
    db.select().from(accounts).where(eq(accounts.id, id)).get()?.currency ??
    fail(404, 'No such account');
  if (amount === 0 || accountId === ownAccountId) return [];
  const isMirrored = currencyOf(accountId) === currencyOf(ownAccountId);
  const within = isMirrored ? days : Math.min(days, suggestedWithin);
  const linked = readLinkedIds(db);
  const { outTransactionId, inTransactionId } = transferRejections;
  const rejected =
    lineId &&
    readRejected(db, or(eq(outTransactionId, lineId), eq(inTransactionId, lineId))).get(lineId);
  const wanted = Math.abs(amount);
  return readSides(
    db,
    and(
      canBeSide,
      eq(transactions.accountId, accountId),
      gte(transactions.date, addDays(date, -within)),
      lte(transactions.date, addDays(date, within)),
      isMirrored
        ? eq(transactions.amount, -amount)
        : sql`${transactions.amount} * ${-Math.sign(amount)} between ${wanted / 2} and ${wanted * 2}`,
    ),
  )
    .orderBy(
      sql`abs(julianday(${transactions.date}) - julianday(${date}))`,
      transactions.date,
      transactions.id,
    )
    .all()
    .filter(({ id }) => !linked.has(id))
    .map((side) => ({ ...side, isRejected: !!rejected && rejected.has(side.id) }));
}
