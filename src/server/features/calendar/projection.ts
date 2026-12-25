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
import { project } from '../../../shared/projection.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type BalancePoint, balancesOf } from '../../lib/ledger.ts';
import { listOccurrences } from '../recurring/read.ts';

type AccountRow = typeof accounts.$inferSelect;

/** What accounts will hold on each day from `on`, from what is known to come. */
export function readProjection(db: Db, query: ProjectionQuery, on: string): Projection {
  const range = spanRange(query.span, on);
  const all = db.select().from(accounts).orderBy(asc(accounts.sortOrder), asc(accounts.name)).all();
  const chosen = chooseAccounts(all, query.account);
  const ids = chosen.map(({ id }) => id);

  const closed = new Set(all.filter(({ closedAt }) => closedAt !== null).map(({ id }) => id));
  const { horizon, events: recurring } = recurringEvents(db, { closed, to: range.to, on });
  const isOverdue = ({ date }: ExpectedEvent) => date < on;
  const overdue = recurring.filter((event) => isOverdue(event) && ids.includes(event.accountId));
  const entered = enteredEvents(db, ids, range);

  const days = Array.from({ length: daysInRange(range) }, (_, index) => addDays(on, index));
  const balances = balancesOf(db, ids, days);
  const projected = chosen.map(({ id, currency, kind, creditLimit }) => ({
    ...{ id, currency },
    // Before its first record an account holds nothing, as everywhere else in the app.
    balance: balances.get(id)?.[0]?.balance ?? 0,
    floor: kind === 'cash' ? 0 : kind === 'credit' && creditLimit !== null ? -creditLimit : null,
  }));
  return {
    ...{ today: on, range, horizon },
    overdue: new Set(overdue.map((event) => 'occurrenceId' in event && event.occurrenceId)).size,
    currencies: project(range, projected, [
      ...recurring.filter((event) => query.overdue !== 'out' || !isOverdue(event)),
      ...entered,
      ...ids.flatMap((id) => knownBalances(id, balances.get(id) ?? [], entered)),
    ]),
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
 * account of the series is closed, on whichever side of a transfer.
 */
function recurringEvents(
  db: Db,
  { closed, to, on }: { closed: ReadonlySet<string>; to: string; on: string },
): { horizon: string; events: ExpectedEvent[] } {
  const { horizon, occurrences } = listOccurrences(db, { status: 'open', to }, on);
  const events = occurrences.flatMap((occurrence): ExpectedEvent[] => {
    const { id, seriesId, name, kind, accountId, toAccountId, amount, isEstimate } = occurrence;
    if (closed.has(accountId) || (toAccountId && closed.has(toAccountId))) return [];
    const shared = { source: 'occurrence', occurrenceId: id, seriesId, name, kind } as const;
    const event = { ...shared, isEstimate, date: occurrence.dueDate };
    const leaves = { ...event, id, accountId, amount, otherAccountId: toAccountId };
    if (!toAccountId) return [leaves];
    const arrives = { accountId: toAccountId, amount: -amount, otherAccountId: accountId };
    return [leaves, { ...event, id: `${id}:to`, ...arrives }];
  });
  return { horizon, events };
}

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
 * What a balance that is known for a day to come changes, beyond the transactions up to then: an
 * account that opens next month, for example. With it, each day has the balance that the accounts
 * page will show, plus what is only expected.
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
