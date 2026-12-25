import { and, asc, count, desc, eq, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import { today } from '../../../shared/dates.ts';
import { type Filter, toLedgerFilter } from '../../../shared/filters.ts';
import { defaultCurrency } from '../../../shared/money.ts';
import type {
  Transaction,
  TransactionListQuery,
  TransactionPage,
  TransactionPart,
  TransactionTotals,
  TransferLink,
} from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { matchedTransactions } from '../../lib/ledger.ts';

const matching = (db: Db, filter: Filter) =>
  matchedTransactions(db, toLedgerFilter(filter, 'all', today()));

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
        { value: sql<number>`(${transactions.status} = 'pending')`, descends: true },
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

/** One page of the transactions behind the lines that match. */
export function listTransactions(
  db: Db,
  filter: Filter,
  { cursor, limit, ...by }: TransactionListQuery,
): TransactionPage {
  const matched = matching(db, filter);
  const keys = sortKeys(by, sql<number>`${matched.matchedAmount}`);
  const order = `${by.sort} ${by.order}`;
  const found = db
    .select({
      id: transactions.id,
      matchedAmount: matched.matchedAmount,
      keys: sql<string>`json_array(${sql.join(
        keys.map(({ value }) => value),
        sql`, `,
      )})`,
    })
    .from(matched)
    .innerJoin(transactions, eq(transactions.id, matched.id))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(cursor ? after(keys, readCursor(cursor, order, keys.length)) : undefined)
    .orderBy(...keys.map(({ value, descends }) => (descends ? desc : asc)(value)))
    .limit(limit + 1)
    .all();

  const page = found.slice(0, limit);
  const last = found.length > limit ? page.at(-1) : undefined;
  const byId = new Map(
    readTransactions(
      db,
      page.map(({ id }) => id),
    ).map((row) => [row.id, row]),
  );
  return {
    items: page.flatMap(({ id, matchedAmount }) => {
      const row = byId.get(id);
      return row ? { ...row, matchedAmount } : [];
    }),
    nextCursor: last ? writeCursor(order, JSON.parse(last.keys)) : null,
  };
}

/** Count and plain sums of the amounts that `listTransactions` shows for the same filter. */
export function totalTransactions(db: Db, filter: Filter): TransactionTotals {
  const matched = matching(db, filter);
  const amount = matched.matchedAmount;
  const currencies = db
    .select({
      currency: accounts.currency,
      count: count(),
      in: sql<number>`sum(max(${amount}, 0))`,
      out: sql<number>`sum(min(${amount}, 0))`,
      net: sql<number>`sum(${amount})`,
    })
    .from(matched)
    .innerJoin(transactions, eq(transactions.id, matched.id))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .groupBy(accounts.currency)
    .orderBy(desc(sql`${accounts.currency} = ${defaultCurrency}`), accounts.currency)
    .all();
  return { count: currencies.reduce((sum, row) => sum + row.count, 0), currencies };
}

/** These transactions, in no particular order, without those that are deleted or do not exist. */
function readTransactions(db: Db, ids: string[]): Transaction[] {
  const isLive = isNull(transactions.deletedAt);
  const rows = db
    .select({ row: transactions, payeeName: payees.name })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(and(inIds(transactions.id, ids), isNull(transactions.parentId), isLive))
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
    transfer: links.get(row.id) ?? null,
  });
  return rows.map(({ row, payeeName }) => ({
    ...ownOf(row),
    accountId: row.accountId,
    date: row.date,
    payeeId: row.payeeId,
    payeeName,
    originalDescription: row.originalDescription,
    status: row.status,
    reviewed: row.reviewed,
    flag: row.flag,
    derivedExclusions: row.derivedExclusions,
    recurringOccurrenceId: row.recurringOccurrenceId,
    parts: partsOf.get(row.id)?.map(ownOf) ?? [],
  }));
}

/** By the id of one side, the other side. */
function readTransfers(db: Db, ids: string[]): Map<string, TransferLink> {
  const { outTransactionId, inTransactionId } = transfers;
  const links = new Map<string, TransferLink>();
  for (const [own, other] of [
    [outTransactionId, inTransactionId],
    [inTransactionId, outTransactionId],
  ] as const) {
    const rows = db
      .select({
        own,
        id: transfers.id,
        transactionId: transactions.id,
        accountId: transactions.accountId,
      })
      .from(transfers)
      .innerJoin(transactions, eq(transactions.id, other))
      .where(inIds(own, ids))
      .all();
    for (const { own, ...link } of rows) links.set(own, link);
  }
  return links;
}

export const readTransaction = (db: Db, id: string): Transaction =>
  readTransactions(db, [id])[0] ?? fail(404, 'No such transaction');
