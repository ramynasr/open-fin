import { and, asc, count, desc, eq, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  attachments,
  payees,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import { today } from '../../../shared/dates.ts';
import { toLedgerFilter } from '../../../shared/filters.ts';
import { byCurrency } from '../../../shared/money.ts';
import {
  onlyAccount,
  type RecentTransactions,
  type RegisterFilter,
  type Transaction,
  type TransactionListQuery,
  type TransactionPage,
  type TransactionPart,
  type TransactionTotals,
} from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type LedgerFilter, matchedTransactions, wholeTransactions } from '../../lib/ledger.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { readAccounts, readCategories } from '../reference/service.ts';
import { balancesAfter } from './balances.ts';
import { readTransfers } from './links.ts';

export const ledgerFilterOf = ({ view, ...filter }: RegisterFilter): LedgerFilter => ({
  ...toLedgerFilter(filter, 'all', today()),
  toReview: view === 'review',
});

interface SortKey {
  value: SQL<string | number>;
  descends: boolean;
}

/** What rows are ordered by, down to the id, so that no two rows are equal. */
function sortKeys(
  { sort, order }: Pick<TransactionListQuery, 'sort' | 'order'>,
  matchedAmount: SQL<number>,
): SortKey[] {
  const descends = order === 'desc';
  const date = sql<string>`${transactions.date}`;
  const id = sql<string>`${transactions.id}`;
  const latestFirst = [
    { value: date, descends: true },
    { value: id, descends: true },
  ];
  switch (sort) {
    case 'date':
      return [
        // On top of what cleared, as in the balance after each row.
        { value: sql<number>`(${transactions.status} = 'pending')`, descends },
        { value: date, descends },
        { value: id, descends },
      ];
    case 'amount':
      return [{ value: matchedAmount, descends }, ...latestFirst];
    case 'payee':
      return [
        { value: sql<number>`(${payees.id} is null)`, descends: false },
        { value: sql<string>`coalesce(fold(${payees.name}), '')`, descends },
        ...latestFirst,
      ];
  }
}

/** The rows after the one with these values: beyond it in the first key that differs. */
const after = (keys: SortKey[], values: (string | number)[]) =>
  or(
    ...keys.map(({ value, descends }, index) =>
      and(
        ...keys.slice(0, index).map((key, before) => sql`${key.value} = ${values[before]}`),
        sql`${value} ${sql.raw(descends ? '<' : '>')} ${values[index]}`,
      ),
    ),
  );

const orderOf = ({ sort, order }: Pick<TransactionListQuery, 'sort' | 'order'>) =>
  `${sort} ${order}`;

/** Names the order too, because its values mean nothing under another one. */
const writeCursor = (order: string, values: (string | number)[]) =>
  Buffer.from(JSON.stringify([order, ...values])).toString('base64url');

function readCursor(cursor: string, order: string, length: number): (string | number)[] {
  try {
    const [writtenFor, ...values] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const isUsable = values.every((value: unknown) => ['string', 'number'].includes(typeof value));
    if (writtenFor === order && values.length === length && isUsable) return values;
  } catch {}
  return fail(400, 'This is not a cursor for the list in this order');
}

type PageQuery = Omit<TransactionListQuery, 'view'>;

/** A row of a page, with its place in the order for the cursor. */
interface Found {
  id: string;
  keys: (string | number)[];
  /** What matches of it. Left out when all of it does. */
  matched?: { amount: number; partIds: string[] };
}

/** The rows after the cursor in any order, one more than the page has. It goes through all that match. */
function findMatched(db: Db, filter: LedgerFilter, { cursor, limit, ...by }: PageQuery): Found[] {
  const matched = matchedTransactions(db, filter);
  const keys = sortKeys(by, sql<number>`${matched.matchedAmount}`);
  return db
    .select({
      id: transactions.id,
      amount: matched.matchedAmount,
      partIds: matched.matchedPartIds,
      keys: sql<string>`json_array(${sql.join(
        keys.map(({ value }) => value),
        sql`, `,
      )})`,
    })
    .from(matched)
    .innerJoin(transactions, eq(transactions.id, matched.id))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(cursor ? after(keys, readCursor(cursor, orderOf(by), keys.length)) : undefined)
    .orderBy(...keys.map(({ value, descends }) => (descends ? desc : asc)(value)))
    .limit(limit + 1)
    .all()
    .map(({ id, keys, amount, partIds }) => ({
      ...{ id, keys: JSON.parse(keys), matched: { amount, partIds } },
    }));
}

/**
 * The same as `findMatched` for whole transactions by date. It reads what is pending and what cleared one
 * after the other. An index has what cleared in order, so that stops where the page is full. Few are
 * pending and no index says which, so for those the `+` keeps SQLite from looking up every row in the
 * order of the date: it reads them all once and sorts what it finds.
 */
function findByDate(db: Db, isWanted: SQL, { cursor, limit, ...by }: PageQuery): Found[] {
  const { id, date, status } = transactions;
  const descends = by.order === 'desc';
  const [direction, beyond] = descends ? [desc, sql`<`] : [asc, sql`>`];
  const [group, ...place] = cursor ? readCursor(cursor, orderOf(by), 3) : [];
  const groups = descends ? [1, 0] : [0, 1];
  const first = groups.indexOf(Number(group));
  const found: Found[] = [];
  for (const isPending of groups.slice(Math.max(first, 0))) {
    const isAfter =
      isPending === group && sql`(${date}, ${id}) ${beyond} (${place[0]}, ${place[1]})`;
    const rows = db
      .select({ id, date })
      .from(transactions)
      .where(and(isWanted, (isPending ? eq : ne)(status, 'pending'), isAfter || undefined))
      .orderBy(direction(isPending ? sql`+${date}` : date), direction(id))
      .limit(limit + 1 - found.length)
      .all();
    found.push(...rows.map((row) => ({ id: row.id, keys: [isPending, row.date, row.id] })));
    if (found.length > limit) break;
  }
  return found;
}

/** One page of the transactions behind the lines that match. */
export function listTransactions(
  db: Db,
  filter: RegisterFilter,
  query: PageQuery,
): TransactionPage {
  const { sort, limit } = query;
  const wanted = ledgerFilterOf(filter);
  const whole = sort === 'date' ? wholeTransactions(wanted) : null;
  const found = whole ? findByDate(db, whole, query) : findMatched(db, wanted, query);

  const page = found.slice(0, limit);
  const last = found.length > limit ? page.at(-1) : undefined;
  const byId = new Map(
    readTransactions(
      db,
      page.map(({ id }) => id),
    ).map((row) => [row.id, row]),
  );
  const accountId = sort === 'date' ? onlyAccount(filter) : undefined;
  const balances = accountId ? balancesAfter(db, accountId, [...byId.values()]) : undefined;
  return {
    items: page.flatMap(({ id, matched }) => {
      const row = byId.get(id);
      if (!row) return [];
      const lines = row.parts.length > 0 ? row.parts : [row];
      const matchedAmount = matched?.amount ?? lines.reduce((sum, { amount }) => sum + amount, 0);
      const isPartly = matched && matched.partIds.length < row.parts.length;
      const matchedPartIds = isPartly ? matched.partIds : null;
      return { ...row, matchedAmount, matchedPartIds, balance: balances?.get(id) ?? null };
    }),
    nextCursor: last ? writeCursor(orderOf(query), last.keys) : null,
  };
}

const recentRows = 5;

/** The rows the register begins with when it is opened. */
export function recentTransactions(db: Db): RecentTransactions {
  const { items } = listTransactions(db, {}, { sort: 'date', order: 'desc', limit: recentRows });
  const named = new Set(
    items.flatMap(({ accountId, transfer, categoryId, parts }) => [
      ...[accountId, transfer?.accountId, categoryId],
      ...parts.map((part) => part.categoryId),
    ]),
  );
  const isNamed = ({ id }: { id: string }) => named.has(id);
  return {
    items,
    accounts: readAccounts(db).filter(isNamed),
    categories: readCategories(db).filter(isNamed),
  };
}

/** How many transactions `listTransactions` finds, and the plain sums of the lines behind them. */
export function totalTransactions(db: Db, filter: RegisterFilter): TransactionTotals {
  const matched = matchedTransactions(db, ledgerFilterOf(filter));
  const found = sql`json_array_length(${matched.matchedPartIds})`;
  const all = sql`(select count(*) from ${transactions} as part where part.parent_id = ${matched.id} and part.deleted_at is null)`;
  const order = byCurrency(readPreferences(db).currency);
  const rows = db
    .select({
      currency: accounts.currency,
      count: count(),
      partly: sql<number>`sum(${found} > 0 and ${found} < ${all})`,
      in: sql<number>`sum(${matched.matchedIn})`,
      out: sql<number>`sum(${matched.matchedOut})`,
      net: sql<number>`sum(${matched.matchedAmount})`,
    })
    .from(matched)
    .innerJoin(transactions, eq(transactions.id, matched.id))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .groupBy(accounts.currency)
    .all()
    .sort((a, b) => order(a.currency, b.currency));
  const sum = (key: 'count' | 'partly') => rows.reduce((total, row) => total + row[key], 0);
  const currencies = rows.map(({ partly: _, ...row }) => row);
  return { count: sum('count'), partly: sum('partly'), currencies };
}

/** These transactions, in no particular order, without those that are deleted or do not exist. */
function readTransactions(db: Db, ids: string[]): Transaction[] {
  const isLive = isNull(transactions.deletedAt);
  const rows = db
    .select({ row: transactions, payeeName: payees.name, currency: accounts.currency })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    // The `+` is as in `wholeTransactions`: these are looked up by their ids.
    .where(and(inIds(transactions.id, ids), sql`+${transactions.parentId} is null`, isLive))
    .all();
  const parts = db
    .select()
    .from(transactions)
    .where(and(inIds(transactions.parentId, ids), isLive))
    .orderBy(transactions.id)
    .all();

  const all = [...ids, ...parts.map((part) => part.id)];
  const tags = Map.groupBy(
    db.select().from(transactionTags).where(inIds(transactionTags.transactionId, all)).all(),
    (tag) => tag.transactionId,
  );
  const files = new Map(
    db
      .select({ id: attachments.transactionId, count: count() })
      .from(attachments)
      .where(inIds(attachments.transactionId, ids))
      .groupBy(attachments.transactionId)
      .all()
      .map((row) => [row.id, row.count]),
  );
  const links = readTransfers(db, all);
  const partsOf = Map.groupBy(parts, (part) => part.parentId);
  const ownOf = (row: typeof transactions.$inferSelect): TransactionPart => ({
    id: row.id,
    amount: row.amount,
    categoryId: row.categoryId,
    notes: row.notes,
    tagIds: tags.get(row.id)?.map((tag) => tag.tagId) ?? [],
    excludeFromPlan: row.excludeFromPlan,
    excludeFromReports: row.excludeFromReports,
    derivedExclusions: row.derivedExclusions,
    transfer: links.get(row.id) ?? null,
  });
  return rows.map(({ row, payeeName, currency }) => ({
    ...ownOf(row),
    accountId: row.accountId,
    currency,
    date: row.date,
    payeeId: row.payeeId,
    payeeName,
    originalDescription: row.originalDescription,
    status: row.status,
    reviewed: row.reviewed,
    flag: row.flag,
    recurringOccurrenceId: row.recurringOccurrenceId,
    files: files.get(row.id) ?? 0,
    parts: partsOf.get(row.id)?.map(ownOf) ?? [],
  }));
}

export const readTransaction = (db: Db, id: string): Transaction =>
  readTransactions(db, [id])[0] ?? fail(404, 'No such transaction');
