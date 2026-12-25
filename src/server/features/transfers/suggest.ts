import { and, eq, gte, isNull, lte, ne, type SQL, sql } from 'drizzle-orm';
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
  type TransferSide,
  type TransferSuggestion,
  type TransferSuggestions,
} from '../../../shared/transfers.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';

/** The most suggestions one answer holds. */
const mostAtOnce = 100;
const mostCandidates = 5;
/** Someone who looks for the other side of one transaction gets more than what is suggested. */
const candidatesWithin = 30;

/** Lines that are not deleted and not split, without knowing yet whether they are linked. */
function readLines(db: Db, where?: SQL) {
  const parent = alias(transactions, 'parent');
  return db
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
      manualFields: transactions.manualFields,
      currency: accounts.currency,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .leftJoin(payees, eq(payees.id, sql`coalesce(${parent.payeeId}, ${transactions.payeeId})`))
    .where(
      and(
        isNull(transactions.deletedAt),
        isNull(parent.deletedAt),
        ne(transactions.amount, 0),
        sql`not exists (select 1 from ${transactions} as part where part.parent_id = ${transactions.id})`,
        where,
      ),
    );
}
type Line = ReturnType<ReturnType<typeof readLines>['all']>[number];

const toSide = ({ manualFields: _, currency: __, ...side }: Line): TransferSide => side;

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

const pairKey = (outId: string, inId: string) => `${outId} ${inId}`;

/**
 * Pairs that look like the two sides of one move: opposite amounts in one currency, in different
 * accounts, a few days apart at most. Each line is in one pair at most, that of the nearest day. Left
 * out are lines the owner gave another category than a transfer by hand, and pairs they turned down.
 * Two currencies are never suggested, because no exchange rate is known; the owner can link those.
 */
export function suggestTransfers(db: Db): TransferSuggestions {
  const tree = readCategoryTree(db);
  const linked = readLinkedIds(db);
  const free = readLines(
    db,
    // Most amounts have no opposite, which the database finds out much faster.
    sql`-${transactions.amount} in (select other.amount from ${transactions} as other where other.deleted_at is null)`,
  )
    .all()
    .filter(
      ({ id, categoryId, manualFields }) =>
        !linked.has(id) &&
        (categoryId === null || isTransfer(tree, categoryId) || !manualFields.includes('category')),
    );
  const rejected = new Set(
    db
      .select()
      .from(transferRejections)
      .all()
      .map((pair) => pairKey(pair.outTransactionId, pair.inTransactionId)),
  );

  // Money in by amount, day and account, so that no line is compared with all others.
  const incoming = new Map<string, Map<string, Line[]>>();
  for (const line of free) {
    if (line.amount < 0) continue;
    const key = `${line.currency} ${line.amount} ${line.date}`;
    const accountsThen = incoming.get(key) ?? new Map<string, Line[]>();
    incoming.set(key, accountsThen);
    const lines = accountsThen.get(line.accountId);
    if (lines) lines.push(line);
    else accountsThen.set(line.accountId, [line]);
  }

  function takeOtherSide(out: Line, date: string): Line | undefined {
    const there = incoming.get(`${out.currency} ${-out.amount} ${date}`);
    for (const [accountId, lines] of there ?? []) {
      if (accountId === out.accountId) continue;
      const index = lines.findIndex(({ id }) => !rejected.has(pairKey(out.id, id)));
      if (index !== -1) return lines.splice(index, 1)[0];
    }
    return undefined;
  }

  const items: TransferSuggestion[] = [];
  let waiting = free.filter(({ amount }) => amount < 0);
  // Money mostly arrives after it left.
  for (let gap = 0; gap <= suggestedWithin; gap += 1) {
    for (const days of gap === 0 ? [0] : [gap, -gap]) {
      waiting = waiting.filter((out) => {
        const into = takeOtherSide(out, addDays(out.date, days));
        if (into) items.push({ out: toSide(out), in: toSide(into) });
        return !into;
      });
    }
  }
  const place = ({ out, in: into }: TransferSuggestion) => `${into.date} ${out.date} ${out.id}`;
  items.sort((a, b) => (place(a) < place(b) ? 1 : -1));
  return { count: items.length, items: items.slice(0, mostAtOnce) };
}

/**
 * What in one account could be the other side of this amount, the nearest day first. Between two
 * currencies that is a guess: money the other way, worth between half and double the figure, in the
 * days in which a transfer is suggested.
 */
export function findCandidates(
  db: Db,
  { accountId, ownAccountId, amount, date }: CandidateQuery,
): TransferSide[] {
  const currencyOf = (id: string) =>
    db.select().from(accounts).where(eq(accounts.id, id)).get()?.currency ??
    fail(404, 'No such account');
  if (amount === 0 || accountId === ownAccountId) return [];
  const isMirrored = currencyOf(accountId) === currencyOf(ownAccountId);
  const within = isMirrored ? candidatesWithin : suggestedWithin;
  const linked = readLinkedIds(db);
  const wanted = Math.abs(amount);
  return readLines(
    db,
    and(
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
    .slice(0, mostCandidates)
    .map(toSide);
}
