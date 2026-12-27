import {
  and,
  asc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lte,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm';
import { alias, type SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  attachments,
  payees,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import {
  countsIn,
  type LedgerFilter,
  type LedgerLine,
  type RecordFilter,
} from '../../shared/ledger.ts';
import type { CategoryKind } from '../../shared/lists.ts';
import { foldText } from '../../shared/names.ts';
import { type CategoryTree, readCategoryTree } from './category-tree.ts';
import { inIds } from './in-ids.ts';

export * from '../../shared/ledger.ts';

const parent = alias(transactions, 'parent');
/**
 * What a part of a split takes from its parent, even when the parent has none. Not for the account and
 * the date: triggers keep those on the parts too, and only the columns themselves can use an index.
 */
const shared = <
  K extends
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
const { accountId, date } = transactions;
const payeeId = shared('payeeId');
const status = shared('status');
const reviewed = shared('reviewed');
const flag = shared('flag');
const originalDescription = shared('originalDescription');

const included = (key: 'excludeFromPlan' | 'excludeFromReports') =>
  sql<boolean>`(not (${transactions[key]} or coalesce(${parent[key]}, 0) or ${accounts[key]}))`;
const inPlan = included('excludeFromPlan');
const inReports = included('excludeFromReports');

const ownTags = sql`from ${transactionTags} where ${transactionTags.transactionId} in (${transactions.id}, ${parent.id})`;
const tagIds = sql<
  string[]
>`(select json_group_array(distinct ${transactionTags.tagId}) ${ownTags})`;

const hasFiles = sql`exists (select 1 from ${attachments} where ${attachments.transactionId} in (${transactions.id}, ${parent.id}))`;

const isLine = and(
  isNull(transactions.deletedAt),
  isNull(parent.deletedAt),
  sql`not exists (select 1 from ${transactions} as part where part.parent_id = ${transactions.id} and part.deleted_at is null)`,
);

const planSection = sql<
  LedgerLine['planSection']
>`coalesce(${transactions.planSection}, ${parent.planSection})`;

const lineColumns = {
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
  planSection,
  inPlan,
  inReports,
};
const lineFields = Object.keys(lineColumns);

/**
 * The lines that match a filter, oldest first. Every total in the app is built from these, so that
 * splits, exclusions, deleted rows and category kinds mean the same thing everywhere.
 */
export function ledgerLines(db: Db, filter: LedgerFilter): LedgerLine[] {
  const tree = readCategoryTree(db);
  const query = db
    .select(lineColumns)
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(payees, eq(payees.id, payeeId))
    .where(and(isLine, ...conditions(filter, tree)))
    // With the `+` only the filter picks an index. For the order alone, SQLite would look up every row
    // through the one on the date, which takes longer than to read them all and sort what matches.
    .orderBy(sql`+${date}`, asc(transactions.id));

  // `all()` works out again for each value how to read it, and takes far longer than SQLite does.
  return query.values().map((values): LedgerLine => {
    const raw: Record<string, unknown> = {};
    for (const [index, field] of lineFields.entries()) raw[field] = values[index];
    const row = {
      ...(raw as ReturnType<typeof query.all>[number]),
      // SQLite has no lists and no booleans.
      tagIds: JSON.parse(raw.tagIds as string),
      reviewed: Boolean(raw.reviewed),
      inPlan: Boolean(raw.inPlan),
      inReports: Boolean(raw.inReports),
    };
    const category = row.categoryId ? tree.get(row.categoryId) : undefined;
    const kind = category?.kind ?? (row.amount <= 0 ? 'expense' : 'income');
    return {
      ...row,
      transactionId: row.parentId ?? row.id,
      rootCategoryId: category?.path[0] ?? null,
      categoryPath: category?.path ?? [],
      kind,
      countsAs: countsIn({ ...row, kind }, filter.scope === 'plan' ? 'plan' : 'reports'),
    };
  });
}

/**
 * The transactions behind the matching lines as a subquery, to sort and page through in SQL without
 * reading every line. `matchedAmount` adds up the lines that match, so of a split it holds only the
 * parts that were asked for, which `matchedPartIds` names; it is empty for a transaction that is not
 * split. `matchedIn` and `matchedOut` add up the lines of money in and out. Not for totals of spending
 * or income, unless the filter has `countsAs`.
 */
export const matchedTransactions = (db: Db, filter: LedgerFilter) =>
  db
    .select({
      id: sql<string>`coalesce(${parent.id}, ${transactions.id})`.as('matched_id'),
      matchedAmount: sql<number>`sum(${transactions.amount})`.as('matched_amount'),
      matchedIn: sql<number>`sum(max(${transactions.amount}, 0))`.as('matched_in'),
      matchedOut: sql<number>`sum(min(${transactions.amount}, 0))`.as('matched_out'),
      matchedPartIds:
        sql`json_group_array(${transactions.id}) filter (where ${parent.id} is not null)`
          .mapWith((ids: string): string[] => JSON.parse(ids))
          .as('matched_part_ids'),
    })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(payees, eq(payees.id, payeeId))
    .where(and(isLine, ...conditions(filter, readCategoryTree(db))))
    .groupBy(sql`matched_id`)
    .as('matched');

/**
 * The transactions behind the matching lines as a condition on `transactions` alone, which takes no look
 * at the lines. Only for a filter by nothing but accounts and dates: these a split shares with its parts,
 * so its lines match all together or not at all. Null for any other filter.
 */
export function wholeTransactions(filter: LedgerFilter): SQL | null {
  const { scope, accountIds, from, to, exclude, except, toReview, ...others } = filter;
  const { accountIds: _, ...othersExcept } = except ?? {};
  const isGiven = (value: unknown) => value !== undefined;
  const asksMore = [others, othersExcept].some((part) => Object.values(part).some(isGiven));
  if (scope !== 'all' || toReview || asksMore) return null;
  // The `+` keeps SQLite from the index on the parent, which is null for nearly every row.
  const isWhole = sql`+${transactions.parentId} is null`;
  return and(isWhole, isNull(transactions.deletedAt), ...conditions(filter, new Map())) ?? isWhole;
}

function conditions(filter: LedgerFilter, tree: CategoryTree): (SQL | undefined)[] {
  const { scope, from, to, minAmount, maxAmount, text, transactionIds } = filter;
  const size = sql`abs(${transactions.amount})`;
  const isIn = (name: RecordList, records: RecordFilter): SQL | undefined => {
    const matches: Record<RecordList, (SQL | false | undefined)[]> = {
      accounts: [anyOf(accountId, records.accountIds)],
      categories: [
        anyOf(transactions.categoryId, withDescendants(tree, records.categoryIds)),
        anyOf(transactions.categoryId, records.ownCategoryIds),
        records.uncategorised && isNull(transactions.categoryId),
      ],
      tags: [
        records.tagIds?.length
          ? sql`exists (select 1 ${ownTags} and ${inIds(transactionTags.tagId, records.tagIds)})`
          : undefined,
        records.untagged && sql`not exists (select 1 ${ownTags})`,
      ],
      payees: [anyOf(payeeId, records.payeeIds), records.noPayee && isNull(payeeId)],
    };
    return or(...matches[name].filter((item) => item !== false));
  };
  // A comparison with a missing value is null, which NOT would leave null.
  const not = (match: SQL | undefined) => match && sql`not coalesce(${match}, 0)`;
  const pick = (name: RecordList) => {
    const match = isIn(name, filter);
    return and(
      filter.exclude?.includes(name) ? not(match) : match,
      filter.except && not(isIn(name, filter.except)),
    );
  };

  return [
    scope === 'plan' ? inPlan : scope === 'reports' ? inReports : undefined,
    transactionIds &&
      or(inIds(transactions.id, transactionIds), inIds(transactions.parentId, transactionIds)),
    text
      ? or(
          ...[payees.name, transactions.notes, parent.notes, originalDescription].map(
            (column) => sql`instr(fold(${column}), ${foldText(text)}) > 0`,
          ),
        )
      : undefined,
    pick('accounts'),
    pick('categories'),
    pick('tags'),
    pick('payees'),
    from ? gte(date, from) : undefined,
    to ? lte(date, to) : undefined,
    minAmount === undefined ? undefined : gte(size, minAmount),
    maxAmount === undefined ? undefined : lte(size, maxAmount),
    filter.direction && (filter.direction === 'in' ? gt : lte)(transactions.amount, 0),
    filter.kinds?.length ? or(...filter.kinds.map((kind) => isOfKind(kind, tree))) : undefined,
    filter.countsAs && isCountedAs(filter.countsAs, scope, tree),
    filter.inReports === undefined ? undefined : eq(inReports, Number(filter.inReports)),
    filter.status && eq(status, filter.status),
    filter.reviewed === undefined ? undefined : eq(reviewed, Number(filter.reviewed)),
    filter.flagged === undefined ? undefined : (filter.flagged ? isNotNull : isNull)(flag),
    filter.hasFiles === undefined ? undefined : filter.hasFiles ? hasFiles : not(hasFiles),
    filter.toReview ? or(eq(reviewed, 0), isNull(transactions.categoryId)) : undefined,
  ];
}

type RecordList = NonNullable<LedgerFilter['exclude']>[number];

/** Without a category, the sign says which kind a line is. An amount of zero is spending. */
function isOfKind(kind: CategoryKind, tree: CategoryTree): SQL | undefined {
  const ids = [...tree].filter(([, category]) => category.kind === kind).map(([id]) => id);
  const { categoryId, amount } = transactions;
  if (kind === 'transfer') return inIds(categoryId, ids);
  const hasSign = kind === 'expense' ? lte(amount, 0) : gt(amount, 0);
  return or(inIds(categoryId, ids), and(isNull(categoryId), hasSign));
}

/** The same as `countsIn`: an included transfer counts by its direction, one of zero as spending. */
function isCountedAs(
  side: NonNullable<LedgerFilter['countsAs']>,
  scope: LedgerFilter['scope'],
  tree: CategoryTree,
): SQL | undefined {
  const { amount } = transactions;
  const hasSign = side === 'expense' ? lte(amount, 0) : gt(amount, 0);
  return and(
    scope === 'plan' ? inPlan : inReports,
    or(isOfKind(side, tree), and(isOfKind('transfer', tree), hasSign)),
  );
}

/** With one id SQLite knows that the rows of an index are in order after it, as those of one account are. */
const anyOf = (value: SQLWrapper, ids: string[] | undefined) => {
  const [only, ...others] = ids ?? [];
  if (only === undefined) return undefined;
  return others.length === 0 ? sql`${value} = ${only}` : inIds(value, [only, ...others]);
};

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

/** What one account held, whichever day is asked for. */
export interface AccountBalances {
  /** The day of the account's first balance or transaction. Null without either. */
  since: string | null;
  /** The balance at the end of a day. Null for days before the first record. */
  on: (day: string) => number | null;
}

/**
 * The balances of several accounts, from one read of all of them. A balance is the latest anchor on or
 * before the day plus the transactions after that anchor. Before the first anchor it is worked out
 * backwards from it; without any anchor it starts from zero. Pending transactions count, so an anchor
 * that leaves them out gets those that were still pending when its day ended. Exclusions do not matter.
 */
export function readBalances(db: Db, accountIds: string[]): Map<string, AccountBalances> {
  const [only, ...others] = accountIds;
  // For one account SQLite then reads its own transactions by index, and not those of all.
  const isAsked = (column: SQLiteColumn) =>
    only && others.length === 0 ? eq(column, only) : inIds(column, accountIds);
  const anchorsOf = Map.groupBy(
    db.select().from(anchors).where(isAsked(anchors.accountId)).orderBy(asc(anchors.date)).all(),
    ({ accountId }) => accountId,
  );
  const isOwn = and(
    isAsked(transactions.accountId),
    isNull(transactions.parentId),
    isNull(transactions.deletedAt),
  );
  const movedOf = Map.groupBy(
    db
      .select({
        accountId: transactions.accountId,
        date: transactions.date,
        amount: sql<number>`sum(${transactions.amount})`,
      })
      .from(transactions)
      .where(isOwn)
      .groupBy(transactions.accountId, transactions.date)
      .all(),
    ({ accountId }) => accountId,
  );
  const leavesOutPending = [...anchorsOf]
    .filter(([, known]) => known.some((anchor) => !anchor.includesPending))
    .map(([id]) => id);
  const pendingOf = Map.groupBy(
    leavesOutPending.length > 0
      ? pendingChanges(db, and(isOwn, inIds(transactions.accountId, leavesOutPending)))
      : [],
    ({ accountId }) => accountId,
  );

  return new Map(
    accountIds.map((id) => {
      const moved = runningTotal(movedOf.get(id) ?? []);
      const pending = runningTotal(pendingOf.get(id) ?? []);
      return [id, follow(anchorsOf.get(id) ?? [], moved, pending)];
    }),
  );
}

const totalOn = (totals: DayAmount[], day: string) => latest(totals, day)?.amount ?? 0;

/** The balances of one account, from its anchors by date and its running totals. */
function follow(
  known: (typeof anchors.$inferSelect)[],
  moved: DayAmount[],
  pending: DayAmount[],
): AccountBalances {
  const [since = null] = [known[0]?.date, moved[0]?.date].filter((day) => day != null).sort();
  const on = (day: string) => {
    if (since && day < since) return null;
    const anchor = latest(known, day) ?? known[0];
    if (!anchor) return totalOn(moved, day);
    const start = anchor.includesPending ? 0 : totalOn(pending, anchor.date);
    return anchor.balance + start + totalOn(moved, day) - totalOn(moved, anchor.date);
  };
  return { since, on };
}

/** What balances need of a transaction. */
export type Movement = Pick<
  typeof transactions.$inferSelect,
  'date' | 'amount' | 'status' | 'clearedAt'
>;

/** The day from which the balance of the bank has it. */
export const postedDay = ({ date, clearedAt }: Pick<Movement, 'date' | 'clearedAt'>) =>
  clearedAt && clearedAt > date ? clearedAt : date;

/** One that is not saved yet. */
export interface Coming extends Movement {
  /**
   * The bank had not posted it at its last balance before: `sameDay` when that can only be so if they are
   * of one day, as an older row is probably in that balance, and `any` when it is so whatever the day.
   */
  isNew?: 'sameDay' | 'any';
}

/**
 * What an account held at the end of a day without what was pending then, which is how a bank counts.
 * `coming` counts too. A balance of the bank is of some moment in its day, so what the bank posted later
 * goes on top; one of the owner holds the whole day. When the bank had the same at the end of that day,
 * as `reported` says of any day, it holds what comes as well. Null for an account without any records,
 * and for a day before the first.
 */
export function postedBalance(
  db: Db,
  account: string,
  day: string,
  coming: Coming[] = [],
  reported?: (day: string) => number,
): number | null {
  const isOwn = and(
    eq(transactions.accountId, account),
    isNull(transactions.parentId),
    isNull(transactions.deletedAt),
  );
  const { date, amount, status, clearedAt } = transactions;
  const saved = db
    .select({ date, amount, status, clearedAt })
    .from(transactions)
    .where(isOwn)
    .all();
  const isIt = eq(anchors.accountId, account);
  const known = db.select().from(anchors).where(isIt).orderBy(asc(anchors.date)).all();
  if (known.length === 0 && saved.length === 0) return null;
  const all = [...saved, ...coming];
  const pending = runningTotal(all.flatMap(whilePending));
  const held = follow(known, runningTotal(all), pending).on(day);
  if (held === null) return null;
  const last = latest(known, day);
  const isWholeDay = last && reported?.(last.date) === last.balance;
  const isOnTop = (one: Coming) => {
    if (!last || one.status === 'pending' || !one.isNew) return false;
    if (last.source !== 'import' && last.source !== 'sync') return false;
    if (isWholeDay) return false;
    const posted = postedDay(one);
    return one.isNew === 'any' ? posted <= last.date : posted === last.date;
  };
  const onTop = coming.filter(isOnTop).reduce((sum, one) => sum + one.amount, 0);
  return held - totalOn(pending, day) + onTop;
}

/** The balance of one account at the end of each day given; see `readBalances`. */
export const balanceSeries = (db: Db, account: string, dates: string[]): BalancePoint[] =>
  balancesOf(db, [account], dates).get(account) ?? [];

/** `balanceSeries` for several accounts, with one read for all of them. */
export const balancesOf = (
  db: Db,
  accountIds: string[],
  dates: string[],
): Map<string, BalancePoint[]> =>
  new Map(
    [...readBalances(db, accountIds)].map(([id, { on }]) => [
      id,
      dates.map((date) => ({ date, balance: on(date) })),
    ]),
  );

interface DayAmount {
  date: string;
  amount: number;
}

/** What each pending transaction adds to the pending money on its date, and takes off once cleared. */
function pendingChanges(db: Db, condition: SQL | undefined): (DayAmount & { accountId: string })[] {
  const { accountId, date, amount, status, clearedAt } = transactions;
  const rows = db
    .select({ accountId, date, amount, status, clearedAt })
    .from(transactions)
    .where(and(condition, or(eq(status, 'pending'), isNotNull(clearedAt))))
    .all();
  return rows.flatMap((row) =>
    whilePending(row).map((change) => ({ ...change, accountId: row.accountId })),
  );
}

function whilePending({ date, amount, status, clearedAt }: Movement): DayAmount[] {
  if (status === 'pending') return [{ date, amount }];
  return clearedAt && clearedAt > date
    ? [
        { date, amount },
        { date: clearedAt, amount: -amount },
      ]
    : [];
}

/** Sorted by date, with each amount including all the ones before it. */
function runningTotal(changes: DayAmount[]): DayAmount[] {
  let total = 0;
  return changes
    .toSorted((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map(({ date, amount }) => {
      total += amount;
      return { date, amount: total };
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

/**
 * The day the records begin: that of the first transaction in the accounts that reports include. A
 * comparison goes back no further, because nothing was kept before. With the scope `plan` it is that of
 * the accounts in the plan, and with `all` that of the first transaction in any account.
 */
export const recordsBegin = (db: Db, scope: LedgerFilter['scope'] = 'reports'): string | null =>
  db
    .select({ day: sql<string | null>`min(${transactions.date})` })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        // Parts have the date of their split, and stay behind when that is deleted.
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
        scope === 'all'
          ? undefined
          : eq(scope === 'plan' ? accounts.excludeFromPlan : accounts.excludeFromReports, false),
      ),
    )
    .get()?.day ?? null;
