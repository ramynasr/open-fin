import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  payees,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import { countsIn, type LedgerFilter, type LedgerLine } from '../../shared/ledger.ts';
import { type CategoryTree, readCategoryTree } from './category-tree.ts';

export * from '../../shared/ledger.ts';

const parent = alias(transactions, 'parent');
/** What a part of a split takes from its parent, even when the parent has none. */
const shared = <
  K extends
    | 'accountId'
    | 'date'
    | 'payeeId'
    | 'status'
    | 'reviewed'
    | 'flag'
    | 'originalDescription'
    | 'recurringOccurrenceId',
>(
  key: K,
) =>
  sql<
    (typeof transactions.$inferSelect)[K]
  >`case when ${parent.id} is null then ${transactions[key]} else ${parent[key]} end`;
const accountId = shared('accountId');
const date = shared('date');
const payeeId = shared('payeeId');
const status = shared('status');
const reviewed = shared('reviewed').mapWith(transactions.reviewed);
const flag = shared('flag');
const originalDescription = shared('originalDescription');

const included = (key: 'excludeFromPlan' | 'excludeFromReports') =>
  sql`not (${transactions[key]} or coalesce(${parent[key]}, 0) or ${accounts[key]})`.mapWith(
    Boolean,
  );
const inPlan = included('excludeFromPlan');
const inReports = included('excludeFromReports');

const ownTags = sql`from ${transactionTags} where ${transactionTags.transactionId} in (${transactions.id}, ${parent.id})`;
const tagIds = sql`(select json_group_array(distinct ${transactionTags.tagId}) ${ownTags})`.mapWith(
  (ids: string): string[] => JSON.parse(ids),
);

const isLine = and(
  isNull(transactions.deletedAt),
  isNull(parent.deletedAt),
  sql`not exists (select 1 from ${transactions} as part where part.parent_id = ${transactions.id} and part.deleted_at is null)`,
);

/**
 * The lines that match a filter, oldest first. Every total in the app is built from these, so that
 * splits, exclusions, deleted rows and category kinds mean the same thing everywhere.
 */
export function ledgerLines(db: Db, filter: LedgerFilter): LedgerLine[] {
  const tree = readCategoryTree(db);
  const rows = db
    .select({
      id: transactions.id,
      parentId: transactions.parentId,
      accountId: accounts.id,
      currency: accounts.currency,
      date,
      amount: transactions.amount,
      payeeId,
      payeeName: payees.name,
      categoryId: transactions.categoryId,
      tagIds,
      notes: transactions.notes,
      originalDescription,
      status,
      reviewed,
      flag,
      recurringOccurrenceId: shared('recurringOccurrenceId'),
      planSection: sql<
        LedgerLine['planSection']
      >`coalesce(${transactions.planSection}, ${parent.planSection})`,
      inPlan,
      inReports,
    })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(payees, eq(payees.id, payeeId))
    .where(and(isLine, ...conditions(filter, tree)))
    .orderBy(asc(date), asc(transactions.id))
    .all();

  const lines = rows.map((row): LedgerLine => {
    const category = row.categoryId ? tree.get(row.categoryId) : undefined;
    const kind = category?.kind ?? (row.amount < 0 ? 'expense' : 'income');
    return {
      ...row,
      transactionId: row.parentId ?? row.id,
      rootCategoryId: category?.path[0] ?? null,
      categoryPath: category?.path ?? [],
      kind,
      countsAs: countsIn({ ...row, kind }, filter.scope === 'plan' ? 'plan' : 'reports'),
    };
  });
  const { kinds, countsAs } = filter;
  return lines.filter(
    (line) =>
      (!kinds?.length || kinds.includes(line.kind)) && (!countsAs || line.countsAs === countsAs),
  );
}

/** The transactions behind the matching lines, oldest first; a split is named by its parent. */
export const matchingTransactionIds = (db: Db, filter: LedgerFilter): string[] => [
  ...new Set(ledgerLines(db, filter).map((line) => line.transactionId)),
];

function conditions(filter: LedgerFilter, tree: CategoryTree): (SQL | undefined)[] {
  const { scope, from, to, minAmount, maxAmount, text, transactionIds } = filter;
  const size = sql`abs(${transactions.amount})`;
  const pick = (
    name: NonNullable<LedgerFilter['exclude']>[number],
    ...matches: (SQL | false | undefined)[]
  ) => {
    const match = or(...matches.filter((item) => item !== false));
    if (!match || !filter.exclude?.includes(name)) return match;
    // A comparison with a missing value is null, which NOT would leave null.
    return sql`not coalesce(${match}, 0)`;
  };

  return [
    scope === 'plan' ? inPlan : scope === 'reports' ? inReports : undefined,
    transactionIds &&
      or(inArray(transactions.id, transactionIds), inArray(parent.id, transactionIds)),
    text
      ? or(
          ...[payees.name, transactions.notes, parent.notes, originalDescription].map(
            (column) => sql`instr(lower(${column}), lower(${text})) > 0`,
          ),
        )
      : undefined,
    pick('accounts', anyOf(accounts.id, filter.accountIds)),
    pick(
      'categories',
      anyOf(transactions.categoryId, withDescendants(tree, filter.categoryIds)),
      filter.uncategorised && isNull(transactions.categoryId),
    ),
    pick(
      'tags',
      filter.tagIds?.length
        ? sql`exists (select 1 ${ownTags} and ${inArray(transactionTags.tagId, filter.tagIds)})`
        : undefined,
      filter.untagged && sql`not exists (select 1 ${ownTags})`,
    ),
    pick('payees', anyOf(payeeId, filter.payeeIds)),
    from ? gte(date, from) : undefined,
    to ? lte(date, to) : undefined,
    minAmount === undefined ? undefined : gte(size, minAmount),
    maxAmount === undefined ? undefined : lte(size, maxAmount),
    filter.status && eq(status, filter.status),
    filter.reviewed === undefined ? undefined : eq(reviewed, Number(filter.reviewed)),
    filter.flagged === undefined ? undefined : (filter.flagged ? isNotNull : isNull)(flag),
  ];
}

const anyOf = (value: Parameters<typeof inArray>[0], ids: string[] | undefined) =>
  ids?.length ? inArray(value, ids) : undefined;

function withDescendants(tree: CategoryTree, ids: string[] | undefined): string[] | undefined {
  if (!ids?.length) return undefined;
  const wanted = new Set(ids);
  const found = [...tree].filter(([, { path }]) => path.some((id) => wanted.has(id)));
  // Ids that no longer exist must match nothing, not everything.
  return found.length > 0 ? found.map(([id]) => id) : ids;
}

export interface BalancePoint {
  date: string;
  /** Null for days before the account's first record. */
  balance: number | null;
}

/**
 * The balance at the end of each day given. It is the latest anchor on or before the day plus the
 * transactions after that anchor. Before the first anchor it is worked out backwards from it;
 * without any anchor it starts from zero. Pending transactions count, so those up to the day of an
 * anchor that leaves them out are added to it. Exclusions do not matter.
 */
export function balanceSeries(db: Db, account: string, dates: string[]): BalancePoint[] {
  const known = db
    .select()
    .from(anchors)
    .where(eq(anchors.accountId, account))
    .orderBy(asc(anchors.date))
    .all();
  const { amount } = transactions;
  const days = db
    .select({
      date: transactions.date,
      amount: sql<number>`sum(${amount})`,
      pending: sql<number>`sum(case when ${transactions.status} = 'pending' then ${amount} else 0 end)`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, account),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .groupBy(transactions.date)
    .orderBy(asc(transactions.date))
    .all();

  // From here on, each day holds everything up to its end.
  for (const [index, day] of days.entries()) {
    day.amount += days[index - 1]?.amount ?? 0;
    day.pending += days[index - 1]?.pending ?? 0;
  }
  const movedBy = (on: string) => latest(days, on)?.amount ?? 0;
  const firstDay = [known[0]?.date, days[0]?.date].filter((day) => day !== undefined).sort()[0];

  return dates.map((on) => {
    if (firstDay && on < firstDay) return { date: on, balance: null };
    const anchor = latest(known, on) ?? known[0];
    if (!anchor) return { date: on, balance: movedBy(on) };
    const missing = anchor.includesPending ? 0 : (latest(days, anchor.date)?.pending ?? 0);
    return { date: on, balance: anchor.balance + missing + movedBy(on) - movedBy(anchor.date) };
  });
}

/** The last entry on or before a day, in a list sorted by date. */
function latest<T extends { date: string }>(sorted: T[], on: string): T | undefined {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] as T).date <= on) low = middle + 1;
    else high = middle;
  }
  return sorted[low - 1];
}

/** The balance of one account at the end of a day; see `balanceSeries`. */
export const accountBalance = (db: Db, account: string, on: string): number | null =>
  balanceSeries(db, account, [on])[0]?.balance ?? null;
