import { and, eq, isNull, like, type SQL, sql } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../db/client.ts';
import {
  expectedRefunds,
  importBatches,
  notificationRules,
  payeeAliases,
  payees,
  plannedItems,
  recurringDismissals,
  recurringOccurrences,
  recurringSeries,
  rules,
  savedFilters,
  savedReports,
  settings,
  trackers,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import type { ManualField } from '../../shared/lists.ts';
import { matchText, nameKey } from '../../shared/names.ts';
import type { AdjustedFilter, Usage } from '../../shared/records.ts';
import { mostGroups, type RuleConditions, ruleConditions } from '../../shared/rules.ts';
import { type CategoryTree, readCategoryTree } from './category-tree.ts';
import { fail } from './errors.ts';
import { findsLess, findsNothing, ownCategories, withoutConflicts } from './filter-conflicts.ts';
import { inIds } from './in-ids.ts';
import { payeeNamed } from './payees.ts';
import { updateTransactions } from './transactions.ts';

/*
 * For merging or deleting a category, payee or tag: each function moves everything that points at
 * `from` over to `to`, or away from it when `to` is null. It changes every transaction, deleted
 * ones and parts of splits included, and keeps what `manual_fields` and `category_source` say, except
 * where a category or payee is taken away, so that rules can fill it in again. The caller checks that
 * `to` exists, and that a category has the same kind, and then deletes `from`.
 *
 * They return the ids to pass to `emit('transactions.changed')`.
 */

/**
 * Sub-categories stay where they are. Without a replacement, no planned item may be left.
 *
 * A filter with a category also finds what is under it. Give what does not come under `to` as
 * `released`, and the filters go on finding that too. One that names a category without what is
 * under it is about the same category afterwards, and gets none of those.
 */
export function reassignCategory(
  db: Db,
  from: string,
  to: string | null,
  released: string[] = [],
  { adjusted, before }: Pick<Replacing, 'adjusted' | 'before'> = {},
): string[] {
  if (from === to) return [];
  return db.transaction((tx) => {
    const isPlanned = eq(plannedItems.categoryId, from);
    if (to) tx.update(plannedItems).set({ categoryId: to }).where(isPlanned).run();
    else if (tx.select().from(plannedItems).where(isPlanned).get()) {
      fail(409, 'The plan uses this category', { code: 'category_in_plan' });
    }
    const categoryId = to;
    tx.update(payees)
      .set({ defaultCategoryId: to })
      .where(eq(payees.defaultCategoryId, from))
      .run();
    for (const table of [recurringSeries, expectedRefunds]) {
      tx.update(table).set({ categoryId }).where(eq(table.categoryId, from)).run();
    }
    replaceStoredId(tx, from, to, { released, adjusted, before });

    const rows = tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.categoryId, from))
      .all();
    const ids = rows.map((row) => row.id);
    // Not a plain update: a transfer category brings exclusions, and leaving one takes them away.
    const changed = updateTransactions(tx, ids, { categoryId }, 'manual', { keepProvenance: true });
    if (!to) {
      tx.update(transactions)
        .set({ categorySource: null, manualFields: withoutMark('category') })
        .where(inIds(transactions.id, ids))
        .run();
    }
    return changed;
  });
}

/** What the owner set by hand, less one field. */
const withoutMark = (field: ManualField) =>
  sql`(select json_group_array(value) from json_each(${transactions.manualFields}) where value <> ${field})`;

/** Lets an import or a rule that comes with a name of before find the payee that had it last. */
export function rememberName(db: Db, payeeId: string, pattern: string) {
  db.insert(payeeAliases)
    .values({ payeeId, match: 'exact', pattern })
    .onConflictDoUpdate({
      target: [payeeAliases.match, payeeAliases.pattern],
      set: { payeeId },
    })
    .run();
}

/** The name of `from` becomes an alias of `to`, so that imports find it. */
export function reassignPayee(
  db: Db,
  from: string,
  to: string | null,
  adjusted?: AdjustedFilter[],
): string[] {
  if (from === to) return [];
  return db.transaction((tx) => {
    const payeeId = to;
    if (to) {
      tx.update(payeeAliases).set({ payeeId: to }).where(eq(payeeAliases.payeeId, from)).run();
      // The next file may use the old name again, and must not bring the payee back.
      const merged = tx.select().from(payees).where(eq(payees.id, from)).get();
      if (merged) rememberName(tx, to, merged.nameKey);
    }
    tx.update(expectedRefunds).set({ payeeId }).where(eq(expectedRefunds.payeeId, from)).run();
    const moved = tx
      .update(recurringSeries)
      .set({ payeeId })
      .where(eq(recurringSeries.payeeId, from))
      .returning({ id: recurringSeries.id })
      .all();
    const payable = to
      ? withOpenDates(
          tx,
          to,
          inIds(
            recurringSeries.id,
            moved.map(({ id }) => id),
          ),
        )
      : [];
    moveDismissals(tx, from, to);
    replaceStoredId(tx, from, to, { adjusted });
    const nameOf = (id: string) =>
      tx.select({ name: payees.name }).from(payees).where(eq(payees.id, id)).get()?.name ?? null;
    const name = nameOf(from);
    if (name !== null) renamePayeeInRules(tx, name, to && nameOf(to));
    const rows = tx
      .update(transactions)
      .set({ payeeId, ...(!to && { manualFields: withoutMark('payee') }) })
      .where(eq(transactions.payeeId, from))
      .returning()
      .all();
    return [...new Set([...rows.map((row) => row.parentId ?? row.id), ...payable])];
  });
}

/** What was dismissed about the payments of a payee begins with its id. */
function moveDismissals(db: Db, from: string, to: string | null) {
  const { signature } = recurringDismissals;
  const isOfPayee = like(signature, `${from}:%`);
  if (to) {
    // The other payee can have the same one already, and then its own is enough.
    db.run(
      sql`update or ignore ${recurringDismissals} set signature = ${to} || substr(signature, ${from.length + 1}) where ${isOfPayee}`,
    );
  }
  db.delete(recurringDismissals).where(isOfPayee).run();
}

/**
 * The transactions a payee already had that can pay an open date of the series that came to it. Nothing
 * about them has changed, but they have to be looked at again.
 */
function withOpenDates(db: Db, payeeId: string, isMoved: SQL): string[] {
  const { dueDate } = recurringOccurrences;
  const days = recurringSeries.matchWindowDays;
  const near = sql`${transactions.date} between date(${dueDate}, '-' || ${days} || ' days')
    and date(${dueDate}, '+' || ${days} || ' days')`;
  return db
    .selectDistinct({ id: transactions.id })
    .from(recurringSeries)
    .innerJoin(recurringOccurrences, eq(recurringOccurrences.seriesId, recurringSeries.id))
    .innerJoin(transactions, and(eq(transactions.payeeId, payeeId), near))
    .where(
      and(
        isMoved,
        eq(recurringOccurrences.status, 'open'),
        isNull(transactions.recurringOccurrenceId),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .all()
    .map(({ id }) => id);
}

/**
 * The rules that give this payee. A rule keeps the name of a payee, not its id. Of two payees from
 * when the space between words told them apart, only one is found by the name.
 */
export function rulesForPayee(db: Db, name: string) {
  const key = nameKey(name);
  if (payeeNamed(db, name)?.name !== name) return [];
  return readableRules(db).filter(
    ({ actions }) => typeof actions?.payeeName === 'string' && nameKey(actions.payeeName) === key,
  );
}

/** Without those whose text is no JSON, which the owner sees on the page of the rules. */
export const readableRules = (db: Db) =>
  db
    .select({ id: rules.id, actions: rules.actions, conditions: rules.conditions })
    .from(rules)
    .where(sql`json_valid(${rules.actions}) and json_valid(${rules.conditions})`)
    .all();

/**
 * Call it for a new name too, or a rule would bring the payee back under the old one. A rule that
 * looks for exactly this payee looks for both names from then on: the bank goes on sending the old
 * one, and what is there already has the new one.
 */
export function renamePayeeInRules(db: Db, from: string, to: string | null) {
  for (const { id, actions } of rulesForPayee(db, from)) {
    const { payeeName: _, ...others } = actions;
    const next = to === null ? others : { ...others, payeeName: to };
    db.update(rules).set({ actions: next }).where(eq(rules.id, id)).run();
  }
  if (to === null) return;
  for (const { id, conditions } of readableRules(db)) {
    const next = withPayee(conditions, from, to);
    if (next) db.update(rules).set({ conditions: next }).where(eq(rules.id, id)).run();
  }
}

/** The conditions with a second name for a payee, or null when they stay as they are. */
function withPayee(stored: unknown, from: string, to: string): RuleConditions | null {
  const { data } = ruleConditions.safeParse(stored);
  if (data?.payee?.field !== 'payee' || data.payee.match !== 'exact') return null;
  const { groups } = data.payee;
  const isFor = (name: string) => (group: string[]) =>
    matchText(group[0] ?? '') === matchText(name);
  if (!groups.some(isFor(from)) || groups.some(isFor(to))) return null;
  // When there is no room for another, the new name takes the place of the old one.
  const kept = groups.length < mostGroups ? groups : groups.filter((group) => !isFor(from)(group));
  const next = { ...data, payee: { ...data.payee, groups: [...kept, [to]] } };
  return ruleConditions.safeParse(next).data ?? null;
}

export function reassignTag(
  db: Db,
  from: string,
  to: string | null,
  adjusted?: AdjustedFilter[],
): string[] {
  if (from === to) return [];
  return db.transaction((tx) => {
    const { tagId, transactionId } = transactionTags;
    const rows = tx
      .select({ id: transactions.id, parentId: transactions.parentId })
      .from(transactionTags)
      .innerJoin(transactions, eq(transactions.id, transactionId))
      .where(eq(tagId, from))
      .all();
    if (to) {
      tx.run(
        sql`insert or ignore into ${transactionTags} (transaction_id, tag_id) select ${transactionId}, ${to} from ${transactionTags} where ${tagId} = ${from}`,
      );
    }
    tx.delete(transactionTags).where(eq(tagId, from)).run();
    replaceStoredId(tx, from, to, { adjusted });
    return [...new Set(rows.map((row) => row.parentId ?? row.id))];
  });
}

/**
 * For deleting an account, which the database does with all that hangs on it. A stored filter goes on
 * without the account, and one about no other account finds nothing. What was dismissed about its
 * payments goes too: an account does not come back.
 */
export function forgetAccount(db: Db, id: string) {
  db.delete(recurringDismissals)
    .where(like(recurringDismissals.signature, `%:${id}:%`))
    .run();
  replaceStoredId(db, id, null, { places: storedIds.filter(({ isFilter }) => isFilter) });
}

interface StoredIds {
  table: SQLiteTable;
  column: SQLiteColumn;
  isFilter?: boolean;
  /**
   * In a list, an id that goes without a replacement stays there and matches nothing, so that the
   * feature can tell the owner that something is missing.
   */
  keepsGone?: boolean;
  /** What `readUsage` counts a row as. A row with the id in two columns counts once. */
  countedAs: StoredUse | 'not counted';
  /** For telling the owner which one a merge has changed. */
  name?: SQLiteColumn;
}
export type StoredUse = keyof Pick<
  Usage,
  'rules' | 'trackers' | 'savedFilters' | 'savedReports' | 'notifications'
>;

/** JSON columns in which features keep ids, always as whole values and never as keys. */
export const storedIds: StoredIds[] = [
  { table: rules, column: rules.conditions, countedAs: 'rules' },
  { table: rules, column: rules.actions, countedAs: 'rules' },
  // What an import would change or has changed is nothing the owner set up.
  { table: importBatches, column: importBatches.preview, countedAs: 'not counted' },
  { table: importBatches, column: importBatches.changes, countedAs: 'not counted' },
  { table: settings, column: settings.value, countedAs: 'not counted' },
  {
    table: notificationRules,
    column: notificationRules.settings,
    isFilter: true,
    keepsGone: true,
    countedAs: 'notifications',
  },
  {
    table: trackers,
    column: trackers.itemIds,
    isFilter: true,
    keepsGone: true,
    countedAs: 'trackers',
  },
  {
    table: savedFilters,
    column: savedFilters.filter,
    isFilter: true,
    countedAs: 'savedFilters',
    name: savedFilters.name,
  },
  {
    table: savedReports,
    column: savedReports.config,
    isFilter: true,
    countedAs: 'savedReports',
    name: savedReports.name,
  },
];

/** The saved filters and reports that find nothing any more since categories moved in the tree. */
export function emptiedFilters(db: Db, before: CategoryTree): AdjustedFilter[] {
  const after = readCategoryTree(db);
  return ([savedFilters, savedReports] as const).flatMap((table) => {
    const [use, value] =
      table === savedFilters
        ? (['savedFilters', savedFilters.filter] as const)
        : (['savedReports', savedReports.config] as const);
    return db
      .select({ name: table.name, text: sql<string>`${value}` })
      .from(table)
      .where(sql`json_valid(${value})`)
      .all()
      .filter(({ text }) => {
        const stored: unknown = JSON.parse(text);
        return findsNothing(stored, after) && !findsNothing(stored, before);
      })
      .map(({ name }) => ({ use, name }));
  });
}

/** Whether the JSON in a column has the id anywhere. */
export const holdsId = (column: SQLiteColumn, id: string) => sql`instr(${column}, ${id}) > 0`;

interface Replacing {
  released?: string[];
  places?: StoredIds[];
  /** Gets the saved filters and reports that lost a part, or find less without that. */
  adjusted?: AdjustedFilter[];
  /** The categories as they were, when some have moved already. */
  before?: CategoryTree;
}

/** The database does not check ids inside JSON, so nothing else keeps these up to date. */
function replaceStoredId(
  db: Db,
  from: string,
  to: string | null,
  { released = [], places = storedIds, adjusted = [], before }: Replacing = {},
) {
  const after = readCategoryTree(db);
  const merge = to ? { from, to, before: before ?? after, after } : null;
  for (const place of places) {
    const { table, column, isFilter = false, keepsGone = false, countedAs, name } = place;
    const instead = to ?? (keepsGone ? from : null);
    const inList = [...(instead ? [instead] : []), ...(isFilter ? released : [])];
    const rows = db
      .select({
        rowid: sql<number>`rowid`,
        value: sql<string>`${column}`,
        name: sql<string>`${name ?? null}`,
      })
      .from(table)
      // One that is cut short holds no id that anything could still read. A merge can matter to a
      // saved filter that names neither of the two, but what is above or below them.
      .where(and(merge && name ? undefined : holdsId(column, from), sql`json_valid(${column})`))
      .all();
    for (const row of rows) {
      let isAdjusted = false;
      const stored: unknown = JSON.parse(row.value);
      const next = replaceId(stored, {
        ...{ from, to, inList, isFilter },
        ...(merge && {
          settle: (next, stored) => withoutConflicts(next, stored, merge),
          onSettled: () => {
            isAdjusted = true;
          },
        }),
      });
      if (merge && (countedAs === 'savedFilters' || countedAs === 'savedReports')) {
        const known = adjusted.find((item) => item.use === countedAs && item.name === row.name);
        if (isAdjusted && known) delete known.findsLess;
        else if (isAdjusted) adjusted.push({ use: countedAs, name: row.name });
        else if (!known && findsLess(next, stored, merge)) {
          adjusted.push({ use: countedAs, name: row.name, findsLess: true });
        }
      }
      const text = JSON.stringify(next);
      if (text === row.value) continue;
      db.update(table)
        .set({ [column.name]: sql`${text}` })
        .where(sql`rowid = ${row.rowid}`)
        .run();
    }
  }
}

interface IdChange {
  from: string;
  /** What comes instead where there is room for one id, and in a list. */
  to: string | null;
  inList: string[];
  isFilter: boolean;
  /** Gives a filter without what contradicts itself now, or null when nothing does. */
  settle?: (next: Record<string, unknown>, stored: Record<string, unknown>) => object | null;
  onSettled?: () => void;
}

/**
 * Without a new id the old one is dropped. A filter that lost its last id would match everything,
 * so there it stays behind and matches nothing.
 */
function replaceId(value: unknown, change: IdChange): unknown {
  const { from, to, inList, isFilter } = change;
  const replace = (item: unknown) => replaceId(item, change);
  if (value === from) return to ?? (isFilter ? from : null);
  if (Array.isArray(value)) {
    if (!value.includes(from)) return value.map(replace);
    const items = [...new Set(value.flatMap((item) => (item === from ? inList : [replace(item)])))];
    return items.length === 0 && isFilter ? [from] : items;
  }
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).filter(([, item]) => isFilter || to || item !== from);
  const next = Object.fromEntries(
    entries.map(([key, item]) => {
      const inOwnList = key === ownCategories && { inList: to ? [to] : [] };
      return [key, replaceId(item, { ...change, ...inOwnList })];
    }),
  );
  const settled = isFilter && change.settle?.(next, value as Record<string, unknown>);
  if (!settled) return next;
  change.onSettled?.();
  return settled;
}
