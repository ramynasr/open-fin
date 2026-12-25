import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  categories,
  payees,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import type { LedgerFilter, LedgerLine, LineKind } from '../../shared/ledger.ts';

export * from '../../shared/ledger.ts';

const parent = alias(transactions, 'parent');
/** What a part of a split takes from its parent. */
const shared = <K extends 'date' | 'payeeId' | 'status' | 'reviewed' | 'flag'>(key: K) =>
  sql<(typeof transactions.$inferSelect)[K]>`coalesce(${parent[key]}, ${transactions[key]})`;
const date = shared('date');
const payeeId = shared('payeeId');
const status = shared('status');
const reviewed = shared('reviewed').mapWith(transactions.reviewed);
const flag = shared('flag');
const accountId = sql<string>`coalesce(${parent.accountId}, ${transactions.accountId})`;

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
      originalDescription: sql<
        string | null
      >`coalesce(${parent.originalDescription}, ${transactions.originalDescription})`,
      status,
      reviewed,
      flag,
      recurringOccurrenceId: sql<
        string | null
      >`coalesce(${parent.recurringOccurrenceId}, ${transactions.recurringOccurrenceId})`,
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
    const direction = row.amount < 0 ? 'expense' : 'income';
    const kind = category?.kind ?? direction;
    const isIncluded = filter.scope !== 'all';
    return {
      ...row,
      transactionId: row.parentId ?? row.id,
      rootCategoryId: category?.path[0] ?? null,
      categoryPath: category?.path ?? [],
      kind,
      countsAs: kind !== 'transfer' ? kind : isIncluded ? direction : null,
    };
  });
  const { kinds } = filter;
  return kinds?.length ? lines.filter((line) => kinds.includes(line.kind)) : lines;
}

function conditions(filter: LedgerFilter, tree: CategoryTree): (SQL | undefined)[] {
  const { scope, from, to, minAmount, maxAmount } = filter;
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

type CategoryTree = Map<string, { kind: LineKind; path: string[] }>;

/** Every category with its path from the root, whose kind counts for all under it. */
function readCategoryTree(db: Db): CategoryTree {
  const { id, parentId, kind } = categories;
  const rows = db.select({ id, parentId, kind }).from(categories).all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Map(
    rows.map((row) => {
      const path = [row.id];
      let root = row;
      for (let up = byId.get(root.parentId ?? ''); up; up = byId.get(up.parentId ?? '')) {
        path.unshift(up.id);
        root = up;
      }
      return [row.id, { kind: root.kind, path }];
    }),
  );
}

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
 * without any anchor it starts from zero. Pending transactions count and exclusions do not matter.
 */
export function balanceSeries(db: Db, account: string, dates: string[]): BalancePoint[] {
  const known = db
    .select({ date: anchors.date, balance: anchors.balance })
    .from(anchors)
    .where(eq(anchors.accountId, account))
    .orderBy(asc(anchors.date))
    .all();
  const days = db
    .select({ date: transactions.date, amount: sql<number>`sum(${transactions.amount})` })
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

  let running = 0;
  const movedBy = days.map((day) => {
    running += day.amount;
    return { date: day.date, total: running };
  });
  const moved = (on: string) => movedBy.findLast((day) => day.date <= on)?.total ?? 0;
  const firstDay = [known[0]?.date, days[0]?.date].filter((day) => day !== undefined).sort()[0];

  return dates.map((on) => {
    if (firstDay && on < firstDay) return { date: on, balance: null };
    const anchor = known.findLast((entry) => entry.date <= on) ?? known[0];
    const balance = anchor ? anchor.balance + moved(on) - moved(anchor.date) : moved(on);
    return { date: on, balance };
  });
}

/** The balance of one account at the end of a day; see `balanceSeries`. */
export const accountBalance = (db: Db, account: string, on: string): number | null =>
  balanceSeries(db, account, [on])[0]?.balance ?? null;
