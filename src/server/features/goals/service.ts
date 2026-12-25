import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, goalEntries, goals, payees, transactions } from '../../../db/schema/index.ts';
import { kindOf } from '../../../shared/accounts.ts';
import { periodOf, today } from '../../../shared/dates.ts';
import {
  type EntryCreate,
  type EntryUpdate,
  type Goal,
  type GoalCreate,
  type GoalDetail,
  type GoalEntry,
  type GoalList,
  type GoalUpdate,
  goalFinish,
  goalMonth,
  goalPace,
  goalTotals,
  type LinkedTransaction,
  overdrawn,
  setAsideBy,
  termsProblem,
} from '../../../shared/goals.ts';
import { formatMoney } from '../../../shared/money.ts';
import { fail } from '../../lib/errors.ts';
import {
  type AccountGoals,
  type GoalRecord,
  goalsByAccount,
  readGoalRecords,
} from '../../lib/goals.ts';
import { inIds } from '../../lib/in-ids.ts';
import { accountBalance } from '../../lib/ledger.ts';

/** What is free in each account. Balances take time, so each is read only once. */
function accountReader(db: Db, all: Map<string, AccountGoals>) {
  const balances = new Map<string, number>();
  return (accountId: string) => {
    const balance = balances.get(accountId) ?? accountBalance(db, accountId, today()) ?? 0;
    balances.set(accountId, balance);
    return { balance, available: balance - (all.get(accountId)?.setAside ?? 0) };
  };
}

type FreeReader = ReturnType<typeof accountReader>;

/** The accounts that hold money in a currency. One that changed since may be left in old entries. */
const readSuitable = (db: Db, currency: Goal['currency']) =>
  new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.currency, currency), eq(accounts.kind, 'cash')))
      .all()
      .map(({ id }) => id),
  );

function toGoal(db: Db, { goal, entries }: GoalRecord, readFree: FreeReader): Goal {
  const on = today();
  const { id, name, currency, accountId, includeInPlan, status, notes, endedOn } = goal;
  const { targetAmount, startDate, targetDate, contributionMode, monthlyAmount } = goal;
  const totals = goalTotals(entries);
  const used = new Set([accountId, ...entries.map((entry) => entry.accountId)]);
  const suitable = readSuitable(db, currency);
  return {
    ...{ id, name, currency, accountId, includeInPlan, status, notes, endedOn },
    ...{ targetAmount, startDate, targetDate, contributionMode, monthlyAmount },
    ...totals,
    left: Math.max(0, targetAmount - totals.saved),
    thisMonth: goalMonth(goal, entries, periodOf(on, 'month'), on),
    pace: goalPace(goal, entries, on),
    finish: goalFinish(goal, entries, on),
    accounts: [...used].flatMap((account) => {
      if (account === null || !suitable.has(account)) return [];
      const own = entries.filter((entry) => entry.accountId === account);
      const setAside = own.reduce((sum, entry) => sum + setAsideBy(entry), 0);
      return [{ accountId: account, setAside, ...readFree(account) }];
    }),
  };
}

export function listGoals(db: Db): GoalList {
  const readFree = accountReader(db, goalsByAccount(db));
  return { goals: readGoalRecords(db).map((record) => toGoal(db, record, readFree)) };
}

const findRecord = (db: Db, id: string): GoalRecord =>
  readGoalRecords(db, [id])[0] ?? fail(404, 'No such goal');

export function readGoal(db: Db, id: string): GoalDetail {
  const record = findRecord(db, id);
  const linked = readLinked(
    db,
    record.entries.flatMap(({ transactionId }) => transactionId ?? []),
  );
  const entries = record.entries.map((row): GoalEntry => {
    const { id, accountId, date, amount, kind, notes, transactionId } = row;
    const transaction = (transactionId && linked.get(transactionId)) || null;
    return { id, accountId, date, amount, kind, notes, transactionId, transaction };
  });
  const goal = toGoal(db, record, accountReader(db, goalsByAccount(db)));
  return { goal, entries: entries.reverse() };
}

/** The transactions, also those that are deleted, by id. */
const readLinked = (db: Db, ids: string[]) =>
  new Map(
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        amount: transactions.amount,
        currency: accounts.currency,
        payee: payees.name,
        deletedAt: transactions.deletedAt,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(payees, eq(payees.id, transactions.payeeId))
      .where(inIds(transactions.id, ids))
      .all()
      .map(({ deletedAt, ...row }): [string, LinkedTransaction] => [
        row.id,
        { ...row, deleted: deletedAt !== null },
      ]),
  );

/** An account that can hold money for a goal: one with money in it, and in the goal's currency. */
function findFunding(db: Db, id: string, currency?: Goal['currency']) {
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!account) return fail(422, 'No such account', { code: 'no_account' });
  if (kindOf(account.type) !== 'cash') {
    fail(422, `${account.name} holds a debt, so nothing can be set aside in it`, {
      code: 'not_cash',
    });
  }
  if (currency && account.currency !== currency) {
    fail(422, `This goal is in ${currency}, and ${account.name} is in ${account.currency}`, {
      code: 'other_currency',
    });
  }
  return account;
}

function checkTerms(terms: Parameters<typeof termsProblem>[0]) {
  const problem = termsProblem(terms);
  if (problem) fail(422, problem.message, { code: 'terms', details: { field: problem.field } });
  checkNotFuture(terms.startDate);
}

function checkNotFuture(date: string) {
  if (date > today()) fail(422, 'Choose today or an earlier day', { code: 'future_date' });
}

/**
 * Changes entries, and refuses the change as a whole when more would be set aside in an account than it
 * holds today. An account that is short already, because its balance fell, only refuses what would make
 * it worse. `goalId` is checked for taking out more than was there on any day.
 */
function changeEntries(db: Db, goalId: string, change: () => void) {
  const before = goalsByAccount(db);
  change();
  const after = goalsByAccount(db);
  const readFree = accountReader(db, after);
  const { goal, entries } = findRecord(db, goalId);
  for (const [accountId, { setAside }] of after) {
    const more = setAside - (before.get(accountId)?.setAside ?? 0);
    if (more <= 0) continue;
    // Also when a withdrawal is undone: the account may have changed since the goal was archived.
    const { name, currency } = findFunding(db, accountId, goal.currency);
    const { available } = readFree(accountId);
    if (available >= 0) continue;
    const free = formatMoney(Math.max(0, available + more), currency);
    fail(422, `${name} has ${free} that is not set aside yet`, { code: 'not_enough' });
  }
  const early = entries.find(({ date }) => date < goal.startDate);
  if (early) {
    fail(422, `This goal starts on ${goal.startDate}. Choose that day or a later one.`, {
      code: 'before_start',
    });
  }
  const wrong = overdrawn(entries);
  if (wrong) {
    const { name } = findFunding(db, wrong.accountId, goal.currency);
    fail(422, `On ${wrong.date} this goal has less than that set aside in ${name}`, {
      code: 'not_set_aside',
    });
  }
}

export function createGoal(db: Db, { opening, ...values }: GoalCreate): Goal {
  return db.transaction((tx) => {
    checkTerms(values);
    const { currency } = findOpen(tx, values.accountId);
    const { id } = tx
      .insert(goals)
      .values({ ...values, currency })
      .returning()
      .get();
    changeEntries(tx, id, () => {
      for (const { accountId, amount } of opening) {
        findOpen(tx, accountId, currency);
        const row = { goalId: id, accountId, amount, date: values.startDate };
        tx.insert(goalEntries)
          .values({ ...row, kind: 'opening' })
          .run();
      }
    });
    return readGoal(tx, id).goal;
  });
}

/** The same for money that goes in, which an account that is closed does not take. */
function findOpen(db: Db, id: string, currency?: Goal['currency']) {
  const account = findFunding(db, id, currency);
  if (account.closedAt) fail(422, `${account.name} is closed`, { code: 'closed_account' });
  return account;
}

export function updateGoal(db: Db, id: string, changes: GoalUpdate): Goal {
  return db.transaction((tx) => {
    const { goal, entries } = findRecord(tx, id);
    const { status = goal.status, accountId } = changes;
    checkTerms({ ...goal, ...changes });
    if (accountId && accountId !== goal.accountId) findOpen(tx, accountId, goal.currency);
    const { startDate = goal.startDate } = changes;
    const first = entries.find(({ kind }) => kind !== 'opening');
    if (first && first.date < startDate) {
      const message = `This goal has an entry on ${first.date}. Choose that day or an earlier one.`;
      fail(422, message, { code: 'before_start' });
    }
    const { setAside } = goalTotals(entries);
    if (status === 'archived' && setAside > 0) {
      const held = formatMoney(setAside, goal.currency);
      fail(422, `${held} is still set aside for this goal. Withdraw it first.`, {
        code: 'set_aside',
      });
    }
    const now = new Date().toISOString();
    const completedAt = status === 'active' ? null : (goal.completedAt ?? now);
    // With `updatedAt` there is always something to set, which Drizzle asks for.
    const values = { ...changes, completedAt, updatedAt: now };
    changeEntries(tx, id, () => {
      tx.update(goals).set(values).where(eq(goals.id, id)).run();
      // What was there already counts from the first day, whichever that is.
      const isOpening = and(eq(goalEntries.goalId, id), eq(goalEntries.kind, 'opening'));
      tx.update(goalEntries).set({ date: startDate }).where(isOpening).run();
    });
    return readGoal(tx, id).goal;
  });
}

/** Its entries go too, so that what they set aside is free again. */
export function deleteGoal(db: Db, id: string) {
  const { changes } = db.delete(goals).where(eq(goals.id, id)).run();
  if (changes === 0) fail(404, 'No such goal');
}

/** Money goes into an active goal and an open account. What comes out needs neither. */
function checkPut(db: Db, { goal }: GoalRecord, accountId: string) {
  if (goal.status !== 'active') {
    fail(422, 'This goal is completed. Reopen it to save more.', { code: 'not_active' });
  }
  findOpen(db, accountId, goal.currency);
}

function checkLink(db: Db, { goal }: GoalRecord, transactionId: string | null | undefined) {
  if (!transactionId) return;
  const transaction = db
    .select({ currency: accounts.currency })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(transactions.id, transactionId),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .get();
  if (!transaction) fail(422, 'No such transaction', { code: 'no_transaction' });
  if (transaction.currency !== goal.currency) {
    fail(422, `This goal is in ${goal.currency}, and that transaction is not`, {
      code: 'other_currency',
    });
  }
}

/** An archived goal is a record of the past: reopen it to change it. */
function findChangeable(db: Db, id: string): GoalRecord {
  const record = findRecord(db, id);
  if (record.goal.status === 'archived') {
    fail(422, 'This goal is archived. Reopen it first.', { code: 'not_active' });
  }
  return record;
}

export function addEntry(db: Db, goalId: string, values: EntryCreate): GoalDetail {
  return db.transaction((tx) => {
    const record = findChangeable(tx, goalId);
    if (values.kind === 'contribute') checkPut(tx, record, values.accountId);
    else findFunding(tx, values.accountId, record.goal.currency);
    checkNotFuture(values.date);
    checkLink(tx, record, values.transactionId);
    changeEntries(tx, goalId, () =>
      tx
        .insert(goalEntries)
        .values({ ...values, goalId })
        .run(),
    );
    return readGoal(tx, goalId);
  });
}

const isEntry = (goalId: string, id: string) =>
  and(eq(goalEntries.id, id), eq(goalEntries.goalId, goalId));

export function updateEntry(db: Db, goalId: string, id: string, changes: EntryUpdate): GoalDetail {
  return db.transaction((tx) => {
    const record = findChangeable(tx, goalId);
    const entry = record.entries.find((row) => row.id === id) ?? fail(404, 'No such entry');
    const next = { ...entry, ...changes };
    const isWithdrawal = setAsideBy(entry) < 0;
    if (next.kind !== entry.kind && !(isWithdrawal && setAsideBy(next) < 0)) {
      fail(422, 'Only a withdrawal can change, into the other kind. Delete this and add another.', {
        code: 'other_kind',
      });
    }
    if (entry.kind === 'opening' && next.date !== entry.date) {
      fail(422, 'This counts from the day the goal starts. Change that day in the goal.', {
        code: 'opening_date',
      });
    }
    // What stays is not checked: the account may be closed by now, or the linked transaction deleted.
    const isMoved = next.accountId !== entry.accountId;
    if (!isWithdrawal && (isMoved || next.amount > entry.amount)) {
      checkPut(tx, record, next.accountId);
    } else if (isMoved) findFunding(tx, next.accountId, record.goal.currency);
    checkNotFuture(next.date);
    if (next.transactionId !== entry.transactionId) checkLink(tx, record, next.transactionId);
    const values = { ...changes, updatedAt: new Date().toISOString() };
    changeEntries(tx, goalId, () =>
      tx.update(goalEntries).set(values).where(isEntry(goalId, id)).run(),
    );
    return readGoal(tx, goalId);
  });
}

export function deleteEntry(db: Db, goalId: string, id: string): GoalDetail {
  return db.transaction((tx) => {
    const { entries } = findChangeable(tx, goalId);
    if (!entries.some((row) => row.id === id)) fail(404, 'No such entry');
    changeEntries(tx, goalId, () => tx.delete(goalEntries).where(isEntry(goalId, id)).run());
    return readGoal(tx, goalId);
  });
}
