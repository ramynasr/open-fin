import { asc, eq, max, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, categories, payees, tags, trackers } from '../../../db/schema/index.ts';
import { currentSpan } from '../../../shared/comparison.ts';
import { periodOf, today } from '../../../shared/dates.ts';
import type { LedgerLine } from '../../../shared/ledger.ts';
import { foldName, tidyName } from '../../../shared/names.ts';
import type { Reference } from '../../../shared/reference.ts';
import {
  storedTrackerSettings,
  type Tracker,
  type TrackerCreate,
  type TrackerDetail,
  type TrackerKind,
  type TrackerList,
  type TrackerProblem,
  type TrackerSettings,
  type TrackerUpdate,
  trackerFigures,
  trackerItems,
  trackerLines,
  trackersRange,
  trackerTotal,
} from '../../../shared/trackers.ts';
import { fail } from '../../lib/errors.ts';
import { ledgerLines, recordsBegin } from '../../lib/ledger.ts';
import { readReference } from '../reference/service.ts';

/** The ids as text: reading them as JSON would fail the whole list for one broken row. */
const columns = {
  id: trackers.id,
  name: trackers.name,
  kind: trackers.kind,
  itemIds: sql<string>`${trackers.itemIds}`,
  accountIds: sql<string | null>`${trackers.accountIds}`,
  currency: trackers.currency,
  monthlyTarget: trackers.monthlyTarget,
  averageMonths: trackers.averageMonths,
  nearPercent: trackers.nearTargetPercent,
};
const inOrder = [asc(trackers.position), asc(trackers.id)];
const rowsOf = (db: Db) =>
  db
    .select(columns)
    .from(trackers)
    .orderBy(...inOrder)
    .all();
type Row = ReturnType<typeof rowsOf>[number];

const rowOf = (db: Db, id: string): Row =>
  db.select(columns).from(trackers).where(eq(trackers.id, id)).get() ??
  fail(404, 'No such tracker');

/** Null when the row says something that this version cannot read. */
function readSettings({ id: _, nearPercent: __, ...row }: Row): TrackerSettings | null {
  try {
    const itemIds = JSON.parse(row.itemIds);
    const accountIds = row.accountIds === null ? null : JSON.parse(row.accountIds);
    return storedTrackerSettings.safeParse({ ...row, itemIds, accountIds }).data ?? null;
  } catch {
    return null;
  }
}

const listOf = { category: 'categories', payee: 'payees', tag: 'tags' } as const;
const idsOf = (records: readonly { id: string }[]) => new Set(records.map(({ id }) => id));

/**
 * What the figures of every tracker are made from, with one read of the ledger: of all the months
 * they need, or of this one alone.
 */
function readAll(db: Db, on: string, { isThisMonth = false } = {}) {
  const since = recordsBegin(db);
  const month = periodOf(on, 'month');
  const range = currentSpan(month, on);
  // Not before a tracker needs them: reading them is most of the work.
  let ledger: LedgerLine[] | undefined;
  const readLines = () => {
    ledger ??= ledgerLines(db, {
      scope: 'reports',
      ...(isThisMonth ? range : trackersRange(on, since)),
    });
    return ledger;
  };
  // Not from the reference data, which counts how often each payee is used.
  const idsIn = (table: typeof categories | typeof payees | typeof tags | typeof accounts) =>
    idsOf(db.select({ id: table.id }).from(table).all());
  const known = {
    category: idsIn(categories),
    payee: idsIn(payees),
    tag: idsIn(tags),
    account: idsIn(accounts),
  };

  /** What is left of what a tracker watches, or the problem it has. */
  function find(row: Row) {
    const { id, name } = row;
    const settings = readSettings(row);
    if (!settings) return { tracker: withProblem({ id, name, settings }, 'unreadable') };
    const left = {
      itemIds: settings.itemIds.filter((item) => known[settings.kind].has(item)),
      accountIds: settings.accountIds?.filter((account) => known.account.has(account)) ?? null,
    };
    const gone = {
      items: settings.itemIds.length - left.itemIds.length,
      accounts: (settings.accountIds?.length ?? 0) - (left.accountIds?.length ?? 0),
    };
    const base = { id, name, settings, gone };
    if (left.itemIds.length === 0) return { tracker: withProblem(base, 'no_items') };
    // Without this it would seem to watch every account.
    if (left.accountIds?.length === 0) return { tracker: withProblem(base, 'no_accounts') };
    return { base, watched: { ...settings, ...left } };
  }

  /** A tracker, and what is behind its figures unless it has a problem. */
  function read(row: Row) {
    const found = find(row);
    if (!found.watched) return { tracker: found.tracker };
    const { base, watched } = found;
    const reading = { on, since };
    const own = trackerLines(readLines(), watched);
    const { figures, spending } = trackerFigures(own, watched, row.nearPercent, reading);
    const tracker: Tracker = { ...base, problem: null, figures };
    return {
      tracker,
      spending,
      items: () => {
        const { categories } = readReference(db, true);
        return trackerItems(own, watched, { ...reading, categories });
      },
    };
  }

  /** Only what was spent this month: the `spent` of its figures. Null without a target. */
  function readSpent(row: Row) {
    const { watched } = find(row);
    if (!watched?.monthlyTarget) return null;
    const { currency, monthlyTarget: target } = watched;
    const { amount: spent } = trackerTotal(trackerLines(readLines(), watched), watched, range);
    return { id: row.id, name: row.name, currency, target, spent };
  }
  return { about: { month, range, since }, read, readSpent };
}

const withProblem = (
  tracker: Pick<Tracker, 'id' | 'name' | 'settings'> & Partial<Pick<Tracker, 'gone'>>,
  problem: TrackerProblem,
): Tracker => ({ gone: { items: 0, accounts: 0 }, ...tracker, problem, figures: null });

export function listTrackers(db: Db): TrackerList {
  const { about, read } = readAll(db, today());
  return { ...about, trackers: rowsOf(db).map((row) => read(row).tracker) };
}

/** What the trackers with a target have spent this month, for looking often: it reads one month. */
export function listSpent(db: Db, on: string) {
  const rows = rowsOf(db).filter(({ monthlyTarget }) => monthlyTarget !== null);
  if (rows.length === 0) return [];
  const { readSpent } = readAll(db, on, { isThisMonth: true });
  return rows.flatMap((row) => readSpent(row) ?? []);
}

export function readTracker(db: Db, id: string): TrackerDetail {
  const row = rowOf(db, id);
  const { about, read } = readAll(db, today());
  const { tracker, spending, items } = read(row);
  const running = spending?.current.currencies.find(
    ({ currency }) => currency === tracker.settings?.currency,
  )?.running;
  return { ...about, tracker, running: running ?? null, items: items?.() ?? [] };
}

/** Two trackers with one name could not be told apart. */
function refuseTakenName(db: Db, name: string, self?: string) {
  const wanted = foldName(name);
  const other = db
    .select({ id: trackers.id, name: trackers.name })
    .from(trackers)
    .all()
    .find((tracker) => tracker.id !== self && foldName(tracker.name) === wanted);
  if (!other) return;
  fail(409, `“${other.name}” already exists`, { code: 'name_taken', details: other });
}

function refuseUnknown(reference: Reference, kind: TrackerKind, itemIds: string[]) {
  const known = idsOf(reference[listOf[kind]]);
  if (!itemIds.every((id) => known.has(id))) {
    fail(422, `One of the ${listOf[kind]} no longer exists`, { code: 'unknown_item' });
  }
  if (kind !== 'category') return;
  const income = reference.categories.find(
    (category) => category.kind === 'income' && itemIds.includes(category.id),
  );
  if (income) {
    fail(422, `“${income.name}” is income, and a tracker counts spending`, {
      code: 'income_category',
    });
  }
}

function refuseUnknownAccounts(reference: Reference, accountIds: string[] | null | undefined) {
  const known = idsOf(reference.accounts);
  if (accountIds?.every((id) => known.has(id)) === false) {
    fail(422, 'One of the accounts no longer exists', { code: 'unknown_account' });
  }
}

export function createTracker(db: Db, values: TrackerCreate): { id: string } {
  refuseTakenName(db, values.name);
  const reference = readReference(db, true);
  const { currency = reference.defaultCurrency, ...settings } = values;
  refuseUnknown(reference, settings.kind, settings.itemIds);
  refuseUnknownAccounts(reference, settings.accountIds);
  const last = db
    .select({ position: max(trackers.position) })
    .from(trackers)
    .get();
  return db
    .insert(trackers)
    .values({
      ...settings,
      name: tidyName(settings.name),
      currency,
      position: (last?.position ?? -1) + 1,
    })
    .returning({ id: trackers.id })
    .get();
}

export function updateTracker(db: Db, id: string, changes: TrackerUpdate) {
  const { kind } = rowOf(db, id);
  const { name } = changes;
  if (name !== undefined) refuseTakenName(db, name, id);
  const reference = readReference(db, true);
  if (changes.itemIds) refuseUnknown(reference, changes.kind ?? kind, changes.itemIds);
  refuseUnknownAccounts(reference, changes.accountIds);
  // Setting nothing at all is an error to the database.
  const updatedAt = new Date().toISOString();
  db.update(trackers)
    .set({ ...changes, ...(name !== undefined && { name: tidyName(name) }), updatedAt })
    .where(eq(trackers.id, id))
    .run();
}

/** Nothing happens to the first one moved earlier, or the last one moved later. */
export function moveTracker(db: Db, id: string, to: 'earlier' | 'later') {
  rowOf(db, id);
  db.transaction((tx) => {
    const ids = tx
      .select({ id: trackers.id })
      .from(trackers)
      .orderBy(...inOrder)
      .all()
      .map((tracker) => tracker.id);
    const from = ids.indexOf(id);
    const other = ids[from + (to === 'later' ? 1 : -1)];
    if (other === undefined) return;
    ids[ids.indexOf(other)] = id;
    ids[from] = other;
    ids.forEach((tracker, position) => {
      tx.update(trackers).set({ position }).where(eq(trackers.id, tracker)).run();
    });
  });
}

export function deleteTracker(db: Db, id: string) {
  rowOf(db, id);
  db.delete(trackers).where(eq(trackers.id, id)).run();
}
