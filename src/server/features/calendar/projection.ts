import { and, asc, eq, gt, isNull, lte } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, payees, transactions } from '../../../db/schema/index.ts';
import {
  type ExpectedEvent,
  type Projection,
  type ProjectionQuery,
  spanRange,
} from '../../../shared/calendar.ts';
import { addDays, type DateRange, daysInRange } from '../../../shared/dates.ts';
import { accountKinds } from '../../../shared/lists.ts';
import { byCurrency } from '../../../shared/money.ts';
import { project } from '../../../shared/projection.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type BalancePoint, balancesOf } from '../../lib/ledger.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { listOccurrences } from '../recurring/read.ts';
import { listExpected } from '../refunds/read.ts';

type AccountRow = typeof accounts.$inferSelect;

/** What accounts will hold on each day from `on`, from what is known to come. */
export const readProjection = (db: Db, { span, ...query }: ProjectionQuery, on: string) =>
  projectAccounts(db, { ...query, range: spanRange(span, on) }, on);

interface AccountsToProject extends Omit<ProjectionQuery, 'span'> {
  /** From today on. */
  range: DateRange;
  /** What an account should not go under, by its id, in place of zero or its credit limit. */
  floors?: ReadonlyMap<string, number>;
}

/** The same for any days from `on`. */
export function projectAccounts(
  db: Db,
  { range, floors, ...query }: AccountsToProject,
  on: string,
): Projection {
  const all = db.select().from(accounts).orderBy(asc(accounts.sortOrder), asc(accounts.name)).all();
  const chosen = chooseAccounts(all, query.account);
  const ids = chosen.map(({ id }) => id);

  const byId = new Map(all.map((account) => [account.id, account]));
  const { horizon, events: repeating } = recurringEvents(db, { accounts: byId, to: range.to, on });
  const isOverdue = ({ date }: ExpectedEvent) => date < on;
  const expected = [...repeating, ...refundEvents(db, byId, on)];
  const overdue = expected.filter((event) => isOverdue(event) && ids.includes(event.accountId));
  const entered = enteredEvents(db, ids, range);

  const days = Array.from({ length: daysInRange(range) }, (_, index) => addDays(on, index));
  const balances = balancesOf(db, ids, days);
  const projected = chosen.map(({ id, currency, kind, creditLimit }) => ({
    ...{ id, currency },
    // Before its first record an account holds nothing, as everywhere else in the app.
    balance: balances.get(id)?.[0]?.balance ?? 0,
    floor:
      floors?.get(id) ??
      (kind === 'cash' ? 0 : kind === 'credit' && creditLimit !== null ? -creditLimit : null),
  }));
  const order = byCurrency(readPreferences(db).currency);
  return {
    ...{ today: on, range, horizon },
    // A transfer is there twice, once for each side.
    overdue: new Set(
      overdue.map((event) => ('occurrenceId' in event ? event.occurrenceId : event.id)),
    ).size,
    currencies: project(range, projected, [
      ...expected.filter((event) => query.overdue !== 'out' || !isOverdue(event)),
      ...entered,
      ...ids.flatMap((id) => knownBalances(id, balances.get(id) ?? [], entered)),
    ]).toSorted((a, b) => order(a.currency, b.currency)),
  };
}

/** The accounts asked for, or else the open cash accounts, or else all that are open. */
function chooseAccounts(all: AccountRow[], ids: string[] | undefined): AccountRow[] {
  const inOrder = all.toSorted(
    (a, b) => accountKinds.indexOf(a.kind) - accountKinds.indexOf(b.kind),
  );
  if (ids) {
    const chosen = inOrder.filter(({ id }) => ids.includes(id));
    return chosen.length === ids.length ? chosen : fail(404, 'No such account');
  }
  const open = inOrder.filter(({ closedAt, hidden }) => closedAt === null && !hidden);
  const cash = open.filter(({ kind }) => kind === 'cash');
  return cash.length > 0 ? cash : open;
}

/**
 * The open occurrences due up to a day, however long ago. What is paid is in the balance through its
 * transaction, or comes with the ones that are entered ahead. Nothing falls due any more when an
 * account of the series is closed, on whichever side of a transfer. An account can get another
 * currency after its transfer was made. What arrives there is then not known, so only the side that
 * the amount belongs to counts.
 */
function recurringEvents(
  db: Db,
  { accounts, to, on }: { accounts: ReadonlyMap<string, AccountRow>; to: string; on: string },
): { horizon: string; events: ExpectedEvent[] } {
  const { horizon, occurrences } = listOccurrences(db, { status: 'open', to }, on);
  const events = occurrences.flatMap((occurrence): ExpectedEvent[] => {
    const { id, seriesId, name, kind, accountId, toAccountId, amount, isEstimate } = occurrence;
    const from = accounts.get(accountId);
    const target = toAccountId ? accounts.get(toAccountId) : undefined;
    if (from?.closedAt || target?.closedAt) return [];
    const shared = { source: 'occurrence', occurrenceId: id, seriesId, name, kind } as const;
    const event = { ...shared, isEstimate, date: occurrence.dueDate };
    const leaves = { ...event, id, accountId, amount, otherAccountId: toAccountId };
    if (!toAccountId || target?.currency !== from?.currency) return [leaves];
    const arrives = { accountId: toAccountId, amount: -amount, otherAccountId: accountId };
    return [leaves, { ...event, id: `${id}:to`, ...arrives }];
  });
  return { horizon, events };
}

/**
 * Refunds that have not come yet, however long ago they were expected. Once one has, it is in the
 * balance through its credit, or comes with what is entered ahead.
 */
const refundEvents = (
  db: Db,
  accounts: ReadonlyMap<string, AccountRow>,
  on: string,
): ExpectedEvent[] =>
  listExpected(db, on)
    .filter(({ accountId }) => !accounts.get(accountId)?.closedAt)
    .map(({ id, payeeName, accountId, amount, expectedDate }) => ({
      ...{ source: 'refund', id, refundId: id, name: payeeName },
      ...{ accountId, amount, date: expectedDate },
    }));

/** Transactions with a date after today. A split is one, with its total. */
function enteredEvents(db: Db, accountIds: string[], { from, to }: DateRange): ExpectedEvent[] {
  const { id, accountId, date, amount, originalDescription, notes } = transactions;
  return db
    .select({ id, accountId, date, amount, payee: payees.name, originalDescription, notes })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        gt(date, from),
        lte(date, to),
        inIds(accountId, accountIds),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(asc(date), asc(id))
    .all()
    .map(({ payee, originalDescription, notes, ...row }) => ({
      ...row,
      source: 'transaction',
      name: payee ?? originalDescription ?? notes,
      transactionId: row.id,
    }));
}

/**
 * What a balance that is known for a day to come changes, beyond the transactions up to then. The
 * owner cannot give one, but a bank can report it ahead of its day. With it, each day has the balance
 * that the accounts page will show, plus what is only expected.
 */
function knownBalances(
  accountId: string,
  series: BalancePoint[],
  entered: ExpectedEvent[],
): ExpectedEvent[] {
  const own = Map.groupBy(
    entered.filter((event) => event.accountId === accountId),
    ({ date }) => date,
  );
  return series.slice(1).flatMap(({ date, balance }, index): ExpectedEvent[] => {
    const moved = own.get(date)?.reduce((sum, { amount }) => sum + amount, 0) ?? 0;
    const amount = (balance ?? 0) - (series[index]?.balance ?? 0) - moved;
    return amount === 0
      ? []
      : [{ source: 'balance', id: `balance:${accountId}:${date}`, accountId, date, amount }];
  });
}
