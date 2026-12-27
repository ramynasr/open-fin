import { and, count, desc, eq, inArray, isNull, lte, max, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  recurringOccurrences,
  recurringSeries,
  transactions,
  transfers,
} from '../../../db/schema/index.ts';
import {
  type Account,
  type AccountCreate,
  type AccountDetail,
  type AccountKind,
  type AccountList,
  type AccountOrder,
  type AccountUpdate,
  type BalanceCorrection,
  type CorrectionCreate,
  type CurrencyUse,
  groupAccounts,
  kindOf,
  type ListedAccount,
} from '../../../shared/accounts.ts';
import { addDays, type DateRange, daysInRange, formatDate, today } from '../../../shared/dates.ts';
import { accountKinds } from '../../../shared/lists.ts';
import type { Currency } from '../../../shared/money.ts';
import { nameKey, tidyName } from '../../../shared/names.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { fail } from '../../lib/errors.ts';
import {
  type AccountGoals,
  dropUsualAccount,
  goalsByAccount,
  goalsNeeding,
} from '../../lib/goals.ts';
import { inIds } from '../../lib/in-ids.ts';
import { accountBalance, balanceSeries, readBalances } from '../../lib/ledger.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { forgetAccount } from '../../lib/reassign.ts';
import { readDismissed, readProgress } from '../imports/progress.ts';
import { afterReopening } from '../recurring/closed-accounts.ts';
import { countReopened, settle } from '../recurring/settle.ts';
import { countRefunds } from '../refunds/read.ts';
import { readSides, readTransfers, withParts } from '../transactions/links.ts';

type Row = typeof accounts.$inferSelect;

const TREND_DAYS = 90;
const SERIES_POINTS = 180;

const { compare } = new Intl.Collator('en-CA', { numeric: true });
const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** Every account, in the order of the pickers; see `readReference`. */
export const readRows = (db: Db): Row[] =>
  db
    .select()
    .from(accounts)
    .all()
    .sort(
      (a, b) =>
        accountKinds.indexOf(a.kind) - accountKinds.indexOf(b.kind) ||
        a.sortOrder - b.sortOrder ||
        compare(a.name, b.name),
    );

function findRow(db: Db, id: string): Row {
  return (
    db.select().from(accounts).where(eq(accounts.id, id)).get() ?? fail(404, 'No such account')
  );
}

const readOpening = (db: Db, accountId: string) =>
  db
    .select()
    .from(anchors)
    .where(and(eq(anchors.accountId, accountId), eq(anchors.source, 'opening')))
    .get();

const repeatsOn = (accountId: string) =>
  or(eq(recurringSeries.accountId, accountId), eq(recurringSeries.toAccountId, accountId));

/** The transactions of an account, a split once and those in the bin as well. */
const isWhole = (accountId: string) =>
  and(eq(transactions.accountId, accountId), isNull(transactions.parentId));

function toAccount(
  db: Db,
  row: Row,
  balance: number | null,
  { setAside, names }: AccountGoals = { setAside: 0, names: [] },
): Account {
  const { id, name, type, kind, institution, currency, creditLimit, interestRateBps } = row;
  const { excludeFromPlan, excludeFromReports, excludeFromNetWorth, closedAt, hidden } = row;
  const opening = readOpening(db, id);
  const recurring = db
    .select({ name: recurringSeries.name })
    .from(recurringSeries)
    .where(repeatsOn(id))
    .orderBy(recurringSeries.name)
    .all();
  const counted = db
    .select({ value: count() })
    .from(transactions)
    .where(and(isWhole(id), isNull(transactions.deletedAt)))
    .get();
  return {
    ...{ id, name, type, kind, institution, currency, creditLimit, interestRateBps },
    ...{ excludeFromPlan, excludeFromReports, excludeFromNetWorth, hidden },
    closed: closedAt !== null,
    openingBalance: opening?.balance ?? null,
    // The anchor holds the end of the day before; see `setOpeningBalance`.
    openingDate: opening ? addDays(opening.date, 1) : null,
    transactionCount: counted?.value ?? 0,
    recurring: recurring.map((series) => series.name),
    // Null is an account whose first record is still to come.
    balance: balance ?? 0,
    imported: readProgress(row, today(), readDismissed(db)[id]),
    setAside,
    available: (balance ?? 0) - setAside,
    goals: names,
    refunds: countRefunds(db, id, today()),
  };
}

const readAccount = (db: Db, id: string): Account =>
  toAccount(db, findRow(db, id), accountBalance(db, id, today()), goalsByAccount(db).get(id));

export function listAccounts(db: Db, includeHidden: boolean): AccountList {
  const rows = readRows(db);
  const isOpen = (row: Row) => !row.hidden && row.closedAt === null;
  const on = today();
  const days = Array.from({ length: TREND_DAYS }, (_, index) =>
    addDays(on, index + 1 - TREND_DAYS),
  );
  const goals = goalsByAccount(db);
  const listed = rows
    .filter((row) => includeHidden || isOpen(row))
    .map((row): ListedAccount => {
      const trend = balanceSeries(db, row.id, days).map(({ balance }) => balance);
      return { ...toAccount(db, row, trend.at(-1) ?? null, goals.get(row.id)), trend };
    });
  return {
    groups: groupAccounts(listed, readPreferences(db).currency),
    hiddenCount: rows.filter((row) => !isOpen(row)).length,
  };
}

export function readDetail(db: Db, id: string, query: Partial<DateRange>): AccountDetail {
  const account = readAccount(db, id);
  const to = query.to ?? today();
  const from = query.from ?? firstRecord(db, id, to);
  if (from > to) fail(400, 'The range ends before it starts');
  const range = { from, to };
  // Counted back from the last day, so that the newest balance is always there.
  const step = Math.ceil(daysInRange(range) / SERIES_POINTS);
  const days: string[] = [];
  for (let day = to; day >= from; day = addDays(day, -step)) days.unshift(day);
  const corrections = db
    .select({
      ...{ id: anchors.id, date: anchors.date, balance: anchors.balance },
      source: sql<BalanceCorrection['source']>`${anchors.source}`,
    })
    .from(anchors)
    .where(and(eq(anchors.accountId, id), inArray(anchors.source, ['manual', 'import'])))
    .orderBy(desc(anchors.date))
    .all();
  return { account, range, series: balanceSeries(db, id, days), corrections };
}

/** The day of the first balance or transaction, or `latest` when there is none before it. */
function firstRecord(db: Db, id: string, latest: string): string {
  const since = readBalances(db, [id]).get(id)?.since;
  return since && since < latest ? since : latest;
}

/**
 * A picker shows little more than the name, so two accounts cannot share one. Those that did before
 * this was asked keep it until it is changed. It gives the name as it is saved.
 */
function freeName(db: Db, name: string, selfId?: string): string {
  const other = db
    .select()
    .from(accounts)
    .all()
    .find((row) => row.id !== selfId && nameKey(row.name) === nameKey(name));
  if (!other) return tidyName(name);
  const which = other.closedAt ? 'a closed' : other.hidden ? 'a hidden' : 'another';
  fail(409, `“${other.name}” is already the name of ${which} account`, {
    code: 'name_taken',
    details: { id: other.id, name: other.name },
  });
}

export function createAccount(db: Db, values: AccountCreate): Account {
  const { openingBalance, openingDate, ...details } = values;
  return db.transaction((tx) => {
    const kind = kindOf(details.type);
    checkLimit(kind, details.creditLimit);
    const { id } = tx
      .insert(accounts)
      .values({
        ...details,
        name: freeName(tx, details.name),
        sortOrder: nextPosition(tx, kind),
      })
      .returning()
      .get();
    changeOpening(tx, id, openingBalance, openingDate);
    return readAccount(tx, id);
  });
}

/** `changedIds` are the transactions to announce: those that paid something in what is another currency now. */
export function updateAccount(
  db: Db,
  id: string,
  changes: AccountUpdate,
): { account: Account; changedIds: string[] } {
  const { openingBalance, openingDate, closed, currencyConfirmed, ...details } = changes;
  return db.transaction((tx) => {
    const row = findRow(tx, id);
    // Drizzle refuses an update without values, which a new opening balance alone would be.
    const next: Partial<typeof accounts.$inferInsert> = {
      ...details,
      updatedAt: new Date().toISOString(),
    };
    // A form can send the name as it is.
    if (details.name !== undefined && details.name !== row.name) {
      next.name = freeName(tx, details.name, id);
    }
    if (closed !== undefined) {
      next.closedAt = closed ? (row.closedAt ?? new Date().toISOString()) : null;
    }
    const kind = kindOf(details.type ?? row.type);
    checkLimit(kind, details.creditLimit);
    const { currency = row.currency } = details;
    const isOtherCurrency = currency !== row.currency;
    if (kind !== row.kind || isOtherCurrency) {
      refuseForGoals(tx, row);
      if (isOtherCurrency && !currencyConfirmed) refuseForTransactions(tx, row, currency);
      dropUsualAccount(tx, id);
    }
    if (kind !== row.kind) {
      next.sortOrder = nextPosition(tx, kind);
      if (kind !== 'credit') next.creditLimit = null;
    }
    tx.update(accounts).set(next).where(eq(accounts.id, id)).run();
    if (closed === false && row.closedAt) afterReopening(tx, id, row.closedAt, today());
    changeOpening(tx, id, openingBalance, openingDate);
    const changedIds = isOtherCurrency ? settle(tx) : [];
    return { account: readAccount(tx, id), changedIds };
  });
}

/** Goals hold money of one currency, and only in accounts that have money in them. */
function refuseForGoals(db: Db, { id, name }: Row) {
  const names = goalsNeeding(db, id);
  if (names.length === 0) return;
  const message = `${name} is used by ${listOf.format(names)}, so it keeps its currency and stays an account for money. Choose another account there first, or archive what is done.`;
  fail(422, message, { code: 'used_by_goals' });
}

/** Every amount keeps its figure in the new currency, which is seldom what the owner is after. */
function refuseForTransactions(db: Db, { id, name, currency }: Row, next: Currency) {
  const { id: rowId, deletedAt } = transactions;
  const rows = db.select({ id: rowId, deletedAt }).from(transactions).where(isWhole(id)).all();
  // Nothing is asked of an account without any, also when another account paid a bill of it. `settle` lets
  // go of that payment, but no figure changes its currency, which is what the question is about.
  if (rows.length === 0) return;
  const live = rows.flatMap((row) => (row.deletedAt === null ? row.id : []));
  // The id of each linked transaction or part, with that of the other side.
  const links = [...readTransfers(db, withParts(db, live))].map(
    ([ownId, { transactionId, partId }]) => [ownId, partId ?? transactionId] as const,
  );
  const sides = readSides(db, links.flat());
  const pairs = links.map(([ownId, otherId]) => [sides.get(ownId), sides.get(otherId)] as const);
  const inBin = rows.length - live.length;
  const unequalTransfers = pairs.filter(
    ([own, other]) => other?.currency === next && own?.amount !== -other.amount,
  ).length;
  const reopened = countReopened(db, id, next);
  const details: CurrencyUse = {
    transactions: rows.length,
    transfers: pairs.filter(([, other]) => other?.currency === currency).length,
    ...(inBin > 0 && { inBin }),
    ...(unequalTransfers > 0 && { unequalTransfers }),
    ...(reopened > 0 && { reopened }),
  };
  const message = `${name} has transactions, and their amounts would keep their figures in another currency. Confirm that first.`;
  fail(409, message, { code: 'currency_in_use', details });
}

function checkLimit(kind: AccountKind, limit: number | null | undefined) {
  if (kind !== 'credit' && typeof limit === 'number') {
    fail(422, 'Only a credit card or a line of credit has a limit', { code: 'no_credit_limit' });
  }
}

function nextPosition(db: Db, kind: AccountKind): number {
  const last = db
    .select({ position: max(accounts.sortOrder) })
    .from(accounts)
    .where(eq(accounts.kind, kind))
    .get();
  return (last?.position ?? -1) + 1;
}

function checkNotFuture(date: string) {
  if (date > today()) fail(422, 'Choose today or an earlier day', { code: 'future_date' });
}

/** The first balance of the bank or the owner, up to and including `day`. */
const firstKnown = (db: Db, accountId: string, day: string) =>
  db
    .select()
    .from(anchors)
    .where(
      and(eq(anchors.accountId, accountId), ne(anchors.source, 'opening'), lte(anchors.date, day)),
    )
    .orderBy(anchors.date)
    .get();

/** Undefined leaves the opening balance as it is, null takes it away. */
function changeOpening(
  db: Db,
  accountId: string,
  balance: number | null | undefined,
  date: string | null | undefined,
) {
  if (balance === undefined) return;
  const current = readOpening(db, accountId);
  if (balance === null || !date) {
    if (current) db.delete(anchors).where(eq(anchors.id, current.id)).run();
    return;
  }
  const day = addDays(date, -1);
  // The day that is already stored needs no permission, only another one does.
  if (current?.date !== day) {
    checkNotFuture(date);
    const known = firstKnown(db, accountId, day);
    if (known) {
      const message = `The balance on ${formatDate(known.date)} is already known. Choose that day or an earlier one.`;
      fail(422, message, { code: 'balance_known' });
    }
  }
  setOpeningBalance(db, accountId, date, balance);
}

export function reorderAccounts(db: Db, { kind, accountIds }: AccountOrder) {
  db.transaction((tx) => {
    const group = readRows(tx).filter((row) => row.kind === kind);
    const moved = new Set(accountIds);
    if (group.filter(({ id }) => moved.has(id)).length < moved.size) {
      fail(422, 'These accounts are not all in the same group', { code: 'wrong_group' });
    }
    const next = accountIds.values();
    group.forEach(({ id }, sortOrder) => {
      const here = moved.has(id) ? (next.next().value as string) : id;
      tx.update(accounts).set({ sortOrder }).where(eq(accounts.id, here)).run();
    });
  });
}

export function addCorrection(
  db: Db,
  accountId: string,
  { date, balance }: CorrectionCreate,
): BalanceCorrection {
  return db.transaction((tx) => {
    findRow(tx, accountId);
    checkNotFuture(date);
    const opening = readOpening(tx, accountId);
    const isBefore = opening && date < opening.date && !firstKnown(tx, accountId, date);
    if (opening && (isBefore || date === opening.date)) {
      const message = `This account opens on ${formatDate(addDays(opening.date, 1))}. For an earlier day, change its opening balance.`;
      fail(422, message, { code: 'before_opening' });
    }
    const isThatDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    const known = tx.select().from(anchors).where(isThatDay).get();
    if (known && known.source !== 'manual') {
      fail(422, 'Your bank already reported a balance for this day. Choose another one.', {
        code: 'balance_known',
      });
    }
    saveAnchor(tx, { accountId, date, balance, source: 'manual' });
    const saved = tx.select().from(anchors).where(isThatDay).get();
    return { id: saved?.id ?? fail(404, 'No such correction'), date, balance, source: 'manual' };
  });
}

export function removeCorrection(db: Db, accountId: string, id: string) {
  const { changes } = db
    .delete(anchors)
    .where(and(eq(anchors.id, id), eq(anchors.accountId, accountId), eq(anchors.source, 'manual')))
    .run();
  if (changes === 0) fail(404, 'No such correction');
}

/**
 * Deletes an account with everything the database hangs on it: transactions, split parts, balances,
 * what repeats from or into it, and what goals have set aside or spent from it. The other side of a
 * transfer stays, because the money did leave or reach that account. It keeps its transfer category,
 * so it does not turn into spending or income.
 *
 * Returns the ids for `emit('transactions.changed')`: the removed transactions, and those that lost
 * the link to one or to what repeated.
 */
export function deleteAccount(db: Db, id: string, name: string): string[] {
  return db.transaction((tx) => {
    if (findRow(tx, id).name !== name) {
      fail(422, 'That is not the name of this account', { code: 'name_mismatch' });
    }
    const rows = tx
      .select({ id: transactions.id, parentId: transactions.parentId })
      .from(transactions)
      .where(eq(transactions.accountId, id))
      .all();
    const removed = rows.map((row) => row.id);
    const links = tx
      .select()
      .from(transfers)
      .where(
        or(inIds(transfers.outTransactionId, removed), inIds(transfers.inTransactionId, removed)),
      )
      .all();
    const sides = links.flatMap((link) => [link.outTransactionId, link.inTransactionId]);
    const linked = tx
      .select({ id: transactions.id, parentId: transactions.parentId })
      .from(transactions)
      .where(inIds(transactions.id, sides))
      .all();
    const paid = tx
      .select({ id: transactions.id, parentId: transactions.parentId })
      .from(transactions)
      .innerJoin(
        recurringOccurrences,
        eq(recurringOccurrences.id, transactions.recurringOccurrenceId),
      )
      .innerJoin(recurringSeries, eq(recurringSeries.id, recurringOccurrences.seriesId))
      .where(repeatsOn(id))
      .all();
    forgetAccount(tx, id);
    tx.delete(accounts).where(eq(accounts.id, id)).run();
    return [...new Set([...rows, ...linked, ...paid].map((row) => row.parentId ?? row.id))];
  });
}
