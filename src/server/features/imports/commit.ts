import { isDeepStrictEqual } from 'node:util';
import { and, eq, isNull, lt, max, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  categories,
  importBatches,
  importTombstones,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import { today } from '../../../shared/dates.ts';
import type { ImportCounts, OfxMapping } from '../../../shared/imports.ts';
import { named, nameKey } from '../../../shared/names.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { fillFromDrafts } from '../../lib/drafts.ts';
import { emit } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import {
  createTransactions,
  type NewTransaction,
  type OwnChanges,
  type TransactionChanges,
  updateEach,
  updateTransactions,
} from '../../lib/transactions.ts';
import { dropStaleLinks } from '../transactions/links.ts';
import { keyOf, occurrenceOf, type Stored } from './dedupe.ts';
import { routeKey } from './keys.ts';
import { contentSource, hasContent, removedRow } from './known.ts';
import { payeeFinder, splitPath } from './names.ts';
import { ownSource } from './own.ts';
import { linkSides } from './own-transfers.ts';
import {
  countRows,
  type DraftPart,
  type DraftRow,
  isRestored,
  newTags,
  ownerBalance,
  type PreviewState,
  planOf,
  type ReviewedRow,
  review,
} from './pipeline.ts';
import { checkReady, findPreview, type Lesson, saveProfile } from './service.ts';
import { readWork } from './work.ts';

type Row = typeof transactions.$inferSelect;
type ExternalId = Pick<
  typeof transactionExternalIds.$inferSelect,
  'accountId' | 'source' | 'externalId'
>;
type Tombstone = typeof importTombstones.$inferSelect;

/** What undo needs to know, kept in `import_batches.changes`. */
export interface BatchChanges {
  /** Existing rows, with the columns the import changed. */
  matched: Matched[];
  /** Rows brought back, with the time they had been deleted at, and how they were then. */
  restored: { id: string; deletedAt: string; work: string }[];
  /** Ids given to matched rows. */
  externalIds: (ExternalId & { transactionId: string })[];
  /** What the bank said of added rows, where it is not the usual, to tell the owner's changes. */
  given: (typeof usual & { id: string })[];
  /**
   * Added rows that came with parts, a flag or a transfer, as in the app's own export, as `readWork`
   * had them then. Missing in an import from before that was possible.
   */
  made?: { id: string; work: string }[];
  /** What was known of rows that were gone for good, with the ones that were added for them. */
  unburied: { transactionId: string; tombstones: Tombstone[] }[];
  balances: {
    accountId: string;
    date: string;
    balance: number;
    before: { balance: number; source: 'import' | 'sync' } | null;
  }[];
  /** The last day of each account in the source. */
  reached: { accountId: string; date: string }[];
  /** The numbers the source has for the accounts. */
  keys: { key: string; accountId: string }[];
  /** What this import taught about files like this one. */
  profile: { id: string; lesson: Lesson } | null;
  /**
   * How an OFX file was read that the owner saved themselves, whose it was as its signature says, and
   * whether a saved way had a part in it. Missing for any other file, and in an import from before
   * this was kept.
   */
  byHand?: { mapping: OfxMapping; signature: string | null; hasWay: boolean };
  /** Records that were added for the rows. All have the time of the batch in both columns. */
  created: { payees: string[]; categories: string[]; tags: string[] };
  /** Rules that were left out because they took too long. */
  slowRuleIds: string[];
  /** Added by undo: how many transactions the owner had worked on and wanted to stay. */
  kept?: number;
}

interface Matched {
  id: string;
  before: Partial<Row>;
  after: Partial<Row>;
  /** Only when it was given tags: those it had, and those it got. */
  tags?: { before: string[]; added: string[] };
}

/** What most added rows have in the columns that `BatchChanges.given` is about. */
export const usual = {
  status: 'cleared' as Row['status'],
  clearedAt: null as string | null,
  checkNumber: null as string | null,
};

interface CommitOptions {
  /** May refuse once it is known what would be saved, before anything is. See `planOf`. */
  check?: (plan: string) => void;
  /** Remembers the mapping under this name. */
  profileName?: string | undefined;
  /** The owner saves it, after they could look at it. */
  isByHand?: boolean;
}

/**
 * Saves a preview: all of it or nothing. Refuses one that still needs the owner, or that was saved
 * or thrown away by now. Listeners hear of it when it is saved.
 */
export async function commitBatch(
  db: Db,
  id: string,
  options: CommitOptions = {},
): Promise<ImportCounts> {
  const saved = db.transaction((tx) => save(tx, id, options));
  const { counts, transactionIds, source, ruleIds } = saved;
  if (transactionIds.length > 0) {
    await emit('transactions.changed', { db, transactionIds, source, ruleIds });
  }
  return counts;
}

function save(db: Db, batchId: string, { check, profileName, isByHand = false }: CommitOptions) {
  const { batch, state } = findPreview(db, batchId);
  const rows = review(db, state);
  const counts = countRows(rows);
  check?.(planOf(db, state, rows));
  checkReady(state);

  const source = batch.source === 'sync' ? 'sync' : 'import';
  const committedAt = new Date().toISOString();
  const matches = rows.flatMap((reviewed): Match[] => {
    const existing = reviewed.action === 'match' && reviewed.verdict?.existing;
    return existing ? [{ ...reviewed, existing }] : [];
  });
  const [earlier, earlierTags] = [readRows(db, matches), readTags(db, matches)];
  const canFill = ({ existing }: Match, field: 'payee' | 'category') => {
    const row = earlier.get(existing.id);
    const isFree = row && !row.manualFields.includes(field);
    if (field === 'payee') return isFree && row.payeeId === null;
    return isFree && row.categoryId === null && !existing.hasParts && !existing.isLinked;
  };
  const { created, payeeIdOf, categoryIdOf, tagIdsOf } = addRecords(
    db,
    [
      ...rows
        .filter(({ action }) => action === 'add')
        .flatMap(({ row }) => [row, ...(row.parts ?? [])]),
      ...matches.filter((match) => canFill(match, 'category')).map(({ row }) => row),
    ],
    rows,
    { createdAt: committedAt, isOwn: state.idSource === ownSource },
  );

  const changes: BatchChanges = {
    ...{ matched: [], restored: [], externalIds: [], given: [], unburied: [], created },
    slowRuleIds: state.slowRuleIds,
    balances: saveBalances(db, state, source),
    reached: saveProgress(db, state),
    keys: saveKeys(db, state),
    profile: saveProfile(db, state, { name: profileName, fileName: batch.fileName }),
  };
  if (isByHand && state.mapping?.format === 'ofx') {
    const hasWay = state.mappingFrom === 'profile' || changes.profile !== null;
    changes.byHand = { mapping: state.mapping, signature: state.signature, hasWay };
  }
  const categoryOf = ({ draft, newCategory }: DraftRow) =>
    categoryIdOf({ categoryId: draft?.categoryId ?? null, newCategory });
  const isNewId = newIds(db, state, rows);
  const nextOccurrence = occurrences(db, rows);

  // What the file and the rules say comes first, and then what only the bank knows.
  const ruleIds = fillFromDrafts(
    db,
    matches.flatMap(({ row, existing }) => {
      if (!row.draft) return [];
      const { categorySource = null, tagIds } = row.draft;
      const own = {
        categoryId: categoryOf(row),
        categorySource: row.draft.categoryId ? categorySource : ('import' as const),
        tagIds: [...tagIds, ...tagIdsOf(row)],
      };
      return [{ id: existing.id, draft: { ...row.draft, ...own } }];
    }),
  );
  const wanted: OwnChanges[] = [];
  for (const match of matches) {
    const { row, existing } = match;
    const { key, externalId, accountId } = row;
    const before = earlier.get(existing.id);
    if (!before || !key) continue;
    const isFirstKey = existing.fingerprints.length === 0;
    const content = hasKey(existing, key) ? null : nextOccurrence(key);
    const details = {
      ...{ notes: row.draft?.notes, checkNumber: row.draft?.checkNumber },
      payeeId: canFill(match, 'payee') ? payeeIdOf(row) : null,
    };
    const facts = changesOf(row, before, existing, details);
    const print = isFirstKey && content && { fingerprint: content };
    wanted.push({ id: existing.id, changes: { ...facts, ...print } });
    const ids = { accountId, transactionId: existing.id };
    if (externalId && isNewId(match)) {
      changes.externalIds.push({ ...ids, source: state.idSource, externalId });
    }
    // The first content key is in a column of the row.
    if (!isFirstKey && content) {
      changes.externalIds.push({ ...ids, source: contentSource, externalId: content });
    }
  }
  updateEach(db, wanted, 'import');
  inGroups(changes.externalIds, (some) => db.insert(transactionExternalIds).values(some).run());
  changes.matched = compare([earlier, readRows(db, matches)], [earlierTags, readTags(db, matches)]);

  const back = new Set<string>();
  const added: NewTransaction[] = [];
  /** By the place in `added`, the row it is for. */
  const addedFor: DraftRow[] = [];
  /** By the place in `added`, the row that was gone. */
  const goneRows = new Map<number, string>();
  for (const reviewed of rows) {
    const { row, verdict, proposal, action } = reviewed;
    const { draft, key, externalId, clearedAt } = row;
    if (action !== 'add' || !draft || !key) continue;
    if (verdict?.existing && isRestored(proposal, verdict)) {
      back.add(verdict.existing.id);
      continue;
    }
    // Another purchase with the same id leaves the removed one as it is.
    if (verdict?.tombstone && !verdict.notes.includes('id_reused'))
      goneRows.set(added.length, verdict.tombstone.id);
    const {
      payeeName: _,
      externalId: __,
      tagIds,
      ruleIds: own = [],
      ruleExclusions,
      ...values
    } = draft;
    ruleIds.push(...own);
    addedFor.push(row);
    added.push({
      ...values,
      ...{ payeeId: payeeIdOf(row), categoryId: categoryOf(row) },
      flag: row.flag ?? null,
      parts: row.parts?.map(({ newCategory, categoryId, tags, transferId: _, ...part }) => ({
        ...part,
        categoryId: categoryIdOf({ newCategory, categoryId }),
        tagIds: tagIdsOf({ tags }),
      })),
      // The bank's balance only has it from this day on.
      clearedAt:
        draft.status === 'cleared' && clearedAt && clearedAt > draft.date ? clearedAt : null,
      tagIds: [...tagIds, ...tagIdsOf(row)],
      ...{ fingerprint: nextOccurrence(key), importBatchId: batch.id },
      externalIds: externalId && isNewId(reviewed) ? [{ source: state.idSource, externalId }] : [],
    });
  }
  const deleted = db
    .select({ id: transactions.id, deletedAt: transactions.deletedAt })
    .from(transactions)
    .where(inIds(transactions.id, back))
    .all();
  dropStaleLinks(db, [...back]);
  updateTransactions(db, [...back], { deletedAt: null }, 'import');
  const work = readWork(db, [...back]);
  changes.restored = deleted.flatMap(({ id, deletedAt }) =>
    deletedAt ? [{ id, deletedAt, work: work.get(id) ?? '' }] : [],
  );

  const addedRows = createTransactions(db, added, 'import');
  const linked = linkSides(
    db,
    rows.map(({ row }) => row),
    new Map(addedFor.map((row, place) => [row, addedRows[place] as Row])),
  );
  const made = addedRows.filter(
    (row, place) => row.flag || added[place]?.parts || linked.has(row.id),
  );
  const madeWork = readWork(
    db,
    made.map(({ id }) => id),
  );
  changes.made = made.map(({ id }) => ({ id, work: madeWork.get(id) ?? '' }));
  const isUnburied = inIds(removedRow, goneRows.values());
  const tombstones = db.delete(importTombstones).where(isUnburied).returning().all();
  const byRow = Map.groupBy(tombstones, ({ id, rowId }) => rowId ?? id);
  changes.unburied = [...goneRows].flatMap(([place, rowId]) => {
    const [row, own] = [addedRows[place], byRow.get(rowId)];
    return row && own ? [{ transactionId: row.id, tombstones: own }] : [];
  });
  changes.given = addedRows.flatMap(({ id, status, clearedAt, checkNumber }) =>
    status !== usual.status || clearedAt || checkNumber
      ? [{ id, status, clearedAt, checkNumber }]
      : [],
  );
  db.update(importBatches)
    .set({ status: 'committed', committedAt, counts, changes, preview: null })
    .where(eq(importBatches.id, batch.id))
    .run();
  const touched = [...addedRows, ...changes.matched, ...changes.restored].map(({ id }) => id);
  return { counts, source, transactionIds: touched, ruleIds } as const;
}

type Match = ReviewedRow & { existing: Stored };

const readRows = (db: Db, matches: Match[]) =>
  new Map(
    db
      .select()
      .from(transactions)
      .where(
        inIds(
          transactions.id,
          matches.map(({ existing }) => existing.id),
        ),
      )
      .all()
      .map((row) => [row.id, row]),
  );

/** So many rows go into one statement. SQLite allows some 32,000 values. */
export function inGroups<T>(rows: T[], write: (rows: T[]) => void) {
  for (let start = 0; start < rows.length; start += 500) write(rows.slice(start, start + 500));
}

const hasKey = ({ fingerprints }: Stored, key: string) =>
  fingerprints.some((fingerprint) => keyOf(fingerprint) === key);

/** Whether a row brings an id that can be kept: one to rely on, that no transaction has yet. */
function newIds(db: Db, { mapping, idSource }: PreviewState, rows: ReviewedRow[]) {
  const { accountId, source, externalId } = transactionExternalIds;
  const isUnstable = !!mapping && mapping.format !== 'open-fin' && mapping.idsUnstable;
  const ids = rows.flatMap(({ row }) => row.externalId ?? []);
  const nameOf = (id: { accountId: string; externalId: string | null }) =>
    JSON.stringify([id.accountId, id.externalId]);
  const taken = new Set(
    db
      .select({ accountId, externalId })
      .from(transactionExternalIds)
      .where(and(eq(source, idSource), inIds(externalId, ids)))
      .all()
      .map(nameOf),
  );
  return ({ row, verdict }: ReviewedRow) =>
    !isUnstable && !verdict?.notes.includes('id_repeated') && !taken.has(nameOf(row));
}

/** Numbers equal rows on from those that are stored already, or were and are remembered. */
function occurrences(db: Db, rows: ReviewedRow[]) {
  const keys = new Set(
    rows.flatMap(({ row, action }) => (action === 'skip' ? [] : (row.key ?? []))),
  );
  const { source, externalId } = transactionExternalIds;
  const isContent = and(eq(source, contentSource), hasContent(externalId, keys));
  const stored = [
    ...db
      .select({ print: transactions.fingerprint })
      .from(transactions)
      .where(hasContent(transactions.fingerprint, keys))
      .all(),
    ...db.select({ print: externalId }).from(transactionExternalIds).where(isContent).all(),
    ...db
      .select({ print: importTombstones.fingerprint })
      .from(importTombstones)
      .where(hasContent(importTombstones.fingerprint, keys))
      .all(),
  ];
  const next = new Map<string, number>();
  for (const { print } of stored) {
    if (!print) continue;
    next.set(keyOf(print), Math.max(next.get(keyOf(print)) ?? 0, occurrenceOf(print) + 1));
  }
  return (key: string) => {
    const occurrence = next.get(key) ?? 0;
    next.set(key, occurrence + 1);
    return `${key}:${occurrence}`;
  };
}

/**
 * What an existing transaction gets from the bank. What the owner entered stays; only what is
 * missing is filled in. The date moves when the bank had it earlier, because nothing can happen
 * after it posted, and the balance of the bank would not hold it otherwise.
 */
function changesOf(
  { draft, date, amount, clearedAt, pending }: DraftRow,
  before: Row,
  existing: Stored,
  details: Partial<Pick<Row, 'payeeId' | 'notes' | 'checkNumber'>>,
): TransactionChanges {
  const wanted: TransactionChanges = {};
  if (!draft || !date || amount === null) return wanted;
  for (const [name, value] of Object.entries(details)) {
    const field = name as keyof typeof details;
    if (before[field] === null && value) wanted[field] = value;
  }
  if (!before.originalDescription || before.status === 'pending') {
    wanted.originalDescription = draft.originalDescription ?? before.originalDescription;
  }
  if (!pending) {
    if (date < before.date && !existing.isLinked) wanted.date = date;
    if (before.status === 'pending') Object.assign(wanted, { status: 'cleared', clearedAt });
    // Entered as cleared, but the bank's balance only has it from this day on.
    else if (!before.clearedAt && clearedAt && clearedAt > before.date)
      wanted.clearedAt = clearedAt;
  }
  // Otherwise the row that posts, often with another id, would not find it.
  else if (existing.byHand && before.status === 'cleared') wanted.status = 'pending';
  if (before.status === 'pending' && before.amount !== amount) wanted.amount = amount;
  return wanted;
}

/** The tags of the matched transactions. */
function readTags(db: Db, matches: Match[]) {
  const ids = matches.map(({ existing }) => existing.id);
  const isOne = inIds(transactionTags.transactionId, ids);
  return Map.groupBy(
    db.select().from(transactionTags).where(isOne).all(),
    ({ transactionId }) => transactionId,
  );
}
type Tagged = ReturnType<typeof readTags>;

/** The columns and tags that are different now, with both values. */
function compare(
  [earlier, later]: [Map<string, Row>, Map<string, Row>],
  [earlierTags, laterTags]: [Tagged, Tagged],
): Matched[] {
  return [...later].flatMap(([id, after]) => {
    const before = earlier.get(id);
    if (!before) return [];
    const different = (Object.keys(after) as (keyof Row)[]).filter((field) => {
      const [a, b] = [before[field], after[field]];
      return field !== 'updatedAt' && a !== b && JSON.stringify(a) !== JSON.stringify(b);
    });
    const pick = (row: Row) => Object.fromEntries(different.map((field) => [field, row[field]]));
    const idsOf = (tags: Tagged) => tags.get(id)?.map(({ tagId }) => tagId) ?? [];
    const had = new Set(idsOf(earlierTags));
    const added = idsOf(laterTags).filter((tagId) => !had.has(tagId));
    const tags = added.length > 0 && { tags: { before: [...had], added } };
    return [{ id, before: pick(before), after: pick(after), ...tags }];
  });
}

/**
 * Adds the payees, categories and tags that are needed, and says which one each row gets. Payees
 * are added when a row asks for one.
 */
function addRecords(
  db: Db,
  categorised: { newCategory: string | null; amount: number | null }[],
  rows: ReviewedRow[],
  { createdAt, isOwn }: { createdAt: string; isOwn: boolean },
) {
  const created: BatchChanges['created'] = { payees: [], categories: [], tags: [] };

  const find = payeeFinder(db, { isExact: isOwn });
  const payeeIds = new Map<string, string>();
  const payeeIdOf = ({ draft }: DraftRow): string | null => {
    const name = draft?.payeeName?.trim();
    if (!name) return null;
    const known = payeeIds.get(nameKey(name)) ?? find(name, null)?.id;
    if (known) return known;
    const { id } = db
      .insert(payees)
      .values({ ...named(name), createdAt, updatedAt: createdAt })
      .returning()
      .get();
    payeeIds.set(nameKey(name), id);
    created.payees.push(id);
    return id;
  };

  const categoryIds = new Map<string | null, string>();
  for (const [path, same] of Map.groupBy(categorised, ({ newCategory }) => newCategory)) {
    if (path === null) continue;
    const total = same.reduce((sum, { amount }) => sum + (amount ?? 0), 0);
    categoryIds.set(path, addCategory(db, path, total, createdAt, created.categories));
  }
  const categoryIdOf = ({
    categoryId,
    newCategory,
  }: Pick<DraftPart, 'categoryId' | 'newCategory'>) =>
    categoryId ?? categoryIds.get(newCategory) ?? null;

  for (const name of newTags(db, rows)) {
    const values = { ...named(name), createdAt, updatedAt: createdAt };
    created.tags.push(db.insert(tags).values(values).returning().get().id);
  }
  const tagIds = new Map(
    db
      .select()
      .from(tags)
      .all()
      .map((tag) => [tag.nameKey, tag.id]),
  );
  const tagIdsOf = ({ tags }: Pick<DraftRow, 'tags'>) =>
    tags.flatMap((tag) => tagIds.get(nameKey(tag)) ?? []);
  return { created, payeeIdOf, categoryIdOf, tagIdsOf };
}

/** Adds the levels of the path that are missing. A new top level is income when more came in. */
function addCategory(db: Db, path: string, total: number, createdAt: string, created: string[]) {
  let parent: typeof categories.$inferSelect | undefined;
  for (const name of splitPath(path)) {
    const parentId = parent?.id ?? null;
    const isUnder = parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId);
    const isIt = and(isUnder, eq(categories.nameKey, nameKey(name)));
    const known = db.select().from(categories).where(isIt).get();
    const last = db
      .select({ order: max(categories.sortOrder) })
      .from(categories)
      .where(isUnder);
    const kind = parent?.kind ?? (total > 0 ? 'income' : 'expense');
    const sortOrder = (last.get()?.order ?? -1) + 1;
    const times = { createdAt, updatedAt: createdAt };
    const values = { ...named(name), parentId, kind, sortOrder, ...times };
    parent = known ?? db.insert(categories).values(values).returning().get();
    if (!known) created.push(parent.id);
  }
  return parent?.id as string;
}

/** Keeps the balances of the bank, except on a day the owner gave one for. */
function saveBalances(db: Db, state: PreviewState, source: 'import' | 'sync') {
  return state.balances.flatMap(({ accountId, date, balance }): BatchChanges['balances'] => {
    if (ownerBalance(db, accountId, date)) return [];
    const isDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    const old = db.select().from(anchors).where(isDay).get();
    const before = old && {
      balance: old.balance,
      source: old.source === 'sync' ? ('sync' as const) : ('import' as const),
    };
    saveAnchor(db, { accountId, date, balance, source });
    return [{ accountId, date, balance, before: before ?? null }];
  });
}

/**
 * Notes how far each account is imported, and says how far this source goes. The app's own export
 * holds what a filter found, so it does not say that a bank has nothing else up to its last day.
 */
function saveProgress(db: Db, state: PreviewState): BatchChanges['reached'] {
  if (state.idSource === ownSource) return [];
  const days = [
    ...state.rows.flatMap(({ accountId, date }) => (date ? [{ accountId, date }] : [])),
    ...state.periods.map(({ accountId, to }) => ({ accountId, date: to })),
  ];
  const last = new Map<string, string>();
  for (const { accountId, date } of days) {
    if (date > (last.get(accountId) ?? '')) last.set(accountId, date);
  }
  return [...last].map(([accountId, day]) => {
    const [date = day] = [day, today()].sort();
    const isBehind = or(isNull(accounts.importedThrough), lt(accounts.importedThrough, date));
    db.update(accounts)
      .set({ importedThrough: date })
      .where(and(eq(accounts.id, accountId), isBehind))
      .run();
    return { accountId, date };
  });
}

/** Remembers the number the source has for each account. The own id of one needs no remembering. */
function saveKeys(db: Db, { routes }: PreviewState): BatchChanges['keys'] {
  const keys = routes.flatMap(({ key, accountId }) =>
    accountId && key !== accountId && routeKey(key) ? [{ key: routeKey(key), accountId }] : [],
  );
  for (const { key, accountId } of keys) giveKey(db, key, accountId);
  return keys;
}

/**
 * Makes a number that of one account. The one that had it before loses it, but one number can stand
 * for an account in each currency.
 */
export function giveKey(db: Db, given: string, accountId: string) {
  const key = routeKey(given);
  const all = db.select().from(accounts).all();
  const chosen = all.find(({ id }) => id === accountId);
  if (!chosen) return;
  for (const { id, currency, importKeys } of all) {
    if (currency !== chosen.currency) continue;
    // An earlier version kept whole numbers.
    const known = [...new Set(importKeys.map(routeKey))];
    const others = known.filter((other) => other !== key);
    const isRight = known.includes(key) === (id === accountId);
    const wanted = isRight ? known : id === accountId ? [...others, key].sort() : others;
    if (isDeepStrictEqual(wanted, importKeys)) continue;
    db.update(accounts).set({ importKeys: wanted }).where(eq(accounts.id, id)).run();
  }
}
