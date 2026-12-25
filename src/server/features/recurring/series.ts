import { and, eq, isNull, lt } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  recurringOccurrences as occurrences,
  payees,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import {
  directionOf,
  longestName,
  type SeriesCreate,
  type SeriesUpdate,
} from '../../../shared/recurring.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import { dropPassed, dropWhileClosed, readClosings } from './closed-accounts.ts';
import {
  changeOnce,
  dropAfterEnd,
  dropMissed,
  extendAll,
  generateFirst,
  isOnce,
  regenerate,
  type SeriesRow,
} from './generate.ts';
import { settle } from './settle.ts';

/*
 * Every function that changes something returns the ids of the transactions whose link changed with
 * it, for `emit('transactions.changed')`.
 */

type Values = Omit<SeriesRow, 'id' | 'createdAt' | 'updatedAt' | 'payeeId' | 'matchWindowDays'>;

export const findSeries = (db: Db, id: string): SeriesRow =>
  db.select().from(series).where(eq(series.id, id)).get() ?? fail(404, 'No such recurring series');

export const findAccount = (db: Db, id: string) =>
  db.select().from(accounts).where(eq(accounts.id, id)).get() ??
  fail(422, 'That account no longer exists');

/**
 * The category of a transfer that has none of its own: the one for card payments when it pays a card,
 * otherwise the one for transfers.
 */
export function transferCategory(db: Db, toAccountId: string | null): string | null {
  const to = toAccountId && findAccount(db, toAccountId);
  const bySystemKey = (key: 'card_payment' | 'transfer') =>
    db.select().from(categories).where(eq(categories.systemKey, key)).get()?.id;
  const own = to && to.kind === 'credit' ? bySystemKey('card_payment') : undefined;
  return own ?? bySystemKey('transfer') ?? null;
}

/** A payee can have a longer name than a series. It is never cut inside a character. */
const nameAfter = (payeeName: string) =>
  payeeName
    .slice(0, longestName)
    .replace(/[\ud800-\udbff]$/, '')
    .trim();

/**
 * Refuses what cannot be a series, and fills in the category of a transfer. `before` is what is stored,
 * for a change.
 */
function check(db: Db, values: Values, before?: Values): Values {
  const { kind, amount, accountId, toAccountId, categoryId } = values;
  const from = findAccount(db, accountId);
  for (const id of [accountId, toAccountId]) {
    if (!id || id === before?.accountId || id === before?.toAccountId) continue;
    if (findAccount(db, id).closedAt) {
      const message = 'That account is closed. Open it again, or choose another one.';
      fail(422, message, { code: 'account_closed' });
    }
  }
  if (Math.sign(amount) !== directionOf(kind)) {
    const message = kind === 'income' ? 'Income is above zero' : 'Money going out is below zero';
    fail(422, message, { code: 'wrong_direction' });
  }
  if (kind === 'transfer') {
    if (!toAccountId) fail(422, 'Choose the account it goes to', { code: 'no_destination' });
    const to = findAccount(db, toAccountId);
    if (toAccountId === accountId) {
      fail(422, 'Choose two different accounts', { code: 'same_account' });
    }
    // An account can get another currency later. That must not stop every other change of the series.
    const isKept = accountId === before?.accountId && toAccountId === before.toAccountId;
    if (to.currency !== from.currency && !isKept) {
      const message = 'A transfer that repeats needs two accounts in the same currency';
      fail(422, message, { code: 'other_currency' });
    }
  } else if (toAccountId) {
    fail(422, 'Only a transfer has an account it goes to');
  }
  if (!categoryId) {
    return kind === 'transfer'
      ? { ...values, categoryId: transferCategory(db, toAccountId) }
      : values;
  }
  const tree = readCategoryTree(db);
  if (!tree.has(categoryId)) fail(422, 'That category no longer exists');
  if (isTransfer(tree, categoryId) !== (kind === 'transfer')) {
    const message =
      kind === 'transfer' ? 'A transfer needs a transfer category' : 'Only a transfer has this one';
    fail(422, message, { code: 'wrong_category' });
  }
  return values;
}

function checkEnd({ startDate, endDate }: Pick<Values, 'startDate' | 'endDate'>) {
  if (endDate !== null && endDate < startDate) {
    fail(422, 'It ends before it starts', { code: 'ends_first' });
  }
}

export function createSeries(db: Db, { payeeName, ...given }: SeriesCreate, on: string) {
  return db.transaction((tx) => {
    extendAll(tx, on);
    const values = check(tx, {
      toAccountId: null,
      categoryId: null,
      endDate: null,
      matchMode: 'auto',
      excludeFromPlan: false,
      excludeFromReports: false,
      notes: null,
      ...given,
      name: given.name ?? nameAfter(payeeName),
    });
    checkEnd(values);
    const payeeId = payeeIdFor(tx, payeeName);
    const row = tx
      .insert(series)
      .values({ ...values, payeeId })
      .returning()
      .get();
    generateFirst(tx, row, on);
    const changedIds = settle(tx);
    dropMissed(tx, row, on);
    return { id: row.id, changedIds };
  });
}

/**
 * Changes a series for everything that is open and due from today on. What was due before keeps the
 * amount it had, and a paid one shows its transaction anyway. Occurrences with values of their own
 * keep those, and stay where they are when the schedule changes; see `regenerate`.
 */
export function updateSeries(
  db: Db,
  id: string,
  { payeeName, name, ...changes }: SeriesUpdate,
  on: string,
): string[] {
  return db.transaction((tx) => {
    extendAll(tx, on);
    const row = findSeries(tx, id);
    const kind = changes.kind ?? row.kind;
    if (directionOf(kind) !== directionOf(row.kind)) {
      const message = 'Money in cannot become money out. End this series and add another one.';
      fail(422, message, { code: 'direction_changed' });
    }
    // A bill that becomes a transfer, or the other way round, cannot keep the category it had.
    const switches = (kind === 'transfer') !== (row.kind === 'transfer');
    const payee = payeeNameOf(tx, row);
    // A name nobody chose goes with the payee.
    const isNamedAfter = name === undefined && row.name === payee;
    const { id: _, payeeId: known, matchWindowDays: __, createdAt, updatedAt, ...current } = row;
    const namedAfter = payeeName === undefined ? payee : nameAfter(payeeName);
    const next = check(
      tx,
      {
        ...current,
        ...(switches && { categoryId: null, toAccountId: null }),
        ...changes,
        name: name ?? (isNamedAfter || name === null ? namedAfter : row.name),
      },
      row,
    );
    if (findAccount(tx, next.accountId).currency !== findAccount(tx, row.accountId).currency) {
      const message = 'That account has another currency. End this series and add another one.';
      fail(422, message, { code: 'currency_changed' });
    }
    // One that ended before it began has such dates already, and a form sends them back.
    if (next.startDate !== row.startDate || next.endDate !== row.endDate) checkEnd(next);
    // `changeOnce` gives the only date of a bill that falls due once the new amount all the same.
    if (next.amount !== row.amount) keepPastAmounts(tx, row, on);

    const payeeId = payeeName === undefined ? known : payeeIdFor(tx, payeeName);
    const { schedule, ...others } = next;
    const saved = tx
      .update(series)
      // What cannot be read cannot be written back either, and stays as it is.
      .set({ ...others, ...(schedule && { schedule }), payeeId })
      .where(eq(series.id, id))
      .returning()
      .get();
    const timing = ({ schedule, startDate, endDate }: SeriesRow) =>
      JSON.stringify([schedule, startDate, endDate]);
    const isRetimed = timing(saved) !== timing(row);
    const closedFrom = readClosings(tx);
    const before = closedFrom(row);
    const after = closedFrom(saved);
    // What passed while an account was closed is no date that a new one could give way to.
    if (before && isRetimed && !(isOnce(row) && isOnce(saved))) {
      dropWhileClosed(tx, isOnce(row) ? saved : row, before, on);
    }
    if (isOnce(saved)) changeOnce(tx, saved, row, on);
    else if (isRetimed) regenerate(tx, saved, on);
    if (isRetimed) dropAfterEnd(tx, saved);
    // Only now, because the only date of a bill may just have got another day. A day that the owner
    // chose together with an open account is due, even when it has passed.
    const isChosen = isOnce(saved) && saved.startDate !== row.startDate;
    if (!isChosen) dropPassed(tx, saved, { before, after, on });
    return settle(tx);
  });
}

/** What the series would be called after its payee. */
function payeeNameOf(db: Db, { payeeId, name }: SeriesRow) {
  const payee = payeeId && db.select().from(payees).where(eq(payees.id, payeeId)).get();
  return payee ? nameAfter(payee.name) : name;
}

function keepPastAmounts(db: Db, { id, amount }: SeriesRow, on: string) {
  const isPast = and(lt(occurrences.dueDate, on), isNull(occurrences.amount));
  db.update(occurrences)
    .set({ amount, amountIsKept: true })
    .where(and(eq(occurrences.seriesId, id), isPast))
    .run();
}

/** Nothing falls due after today any more. Everything that was paid, dismissed or overdue stays. */
export function endSeries(db: Db, id: string, on: string): string[] {
  return db.transaction((tx) => {
    extendAll(tx, on);
    const row = findSeries(tx, id);
    // One that is over already keeps its last day.
    const endDate = row.endDate !== null && row.endDate < on ? row.endDate : on;
    tx.update(series).set({ endDate }).where(eq(series.id, id)).run();
    dropAfterEnd(tx, { ...row, endDate });
    return settle(tx);
  });
}

/** Deletes a series with its history. The transactions stay, and can then pay another series. */
export function deleteSeries(db: Db, id: string): string[] {
  return db.transaction((tx) => {
    findSeries(tx, id);
    const paid = tx
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(occurrences, eq(occurrences.id, transactions.recurringOccurrenceId))
      .where(and(eq(occurrences.seriesId, id), isNull(transactions.deletedAt)))
      .all()
      .map((row) => row.id);
    tx.delete(series).where(eq(series.id, id)).run();
    return [...new Set([...paid, ...settle(tx)])];
  });
}

/** What every day needs: the next dates of each series, and the payments for them. */
export function keepUp(db: Db, on: string): string[] {
  extendAll(db, on);
  return settle(db);
}
