import { createHash } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  rules,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import { type ExclusionField, exclusionFields } from '../../../shared/lists.ts';
import {
  decide,
  draftId,
  longestText,
  prepareRules,
  type ReadyRule,
  type RuleBook,
  type RuleCreate,
  type RuleOutcome,
  type RulePreview,
  type RuleRow,
  type RuleRunCounts,
  rulesBehind,
  textsOf,
} from '../../../shared/rules.ts';
import type { Work } from '../../../shared/text-pattern.ts';
import { defaultExclusions, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import type { DraftTransaction } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import { type OwnChanges, updateEach } from '../../lib/transactions.ts';
import { readTransfers } from '../transactions/links.ts';
import { mostForAll, mostForRule, slice } from './limits.ts';
import { readKnown, readStored } from './service.ts';

const mostSamples = 25;

/** Of rows and the rules that match them, which together also take some 20 ms to decide on. */
const decidedInSlice = 100_000;

interface Run {
  ruleId?: string;
  overwriteManual: boolean;
}

/** The rules that are on, and the one that was asked for also when it is off. */
export function readBook(db: Db, { ruleId, draft }: { ruleId?: string; draft?: RuleCreate } = {}) {
  const stored = readStored(db).filter(({ id, enabled }) => enabled || id === ruleId);
  if (ruleId && !stored.some(({ id }) => id === ruleId)) fail(404, 'No such rule');
  const wanted = stored.map((rule) => (draft && rule.id === ruleId ? { ...rule, ...draft } : rule));
  const added = draft && !ruleId ? [{ ...draft, id: draftId }] : [];
  const all = draft?.place === 'first' ? [...added, ...wanted] : [...wanted, ...added];
  return prepareRules(all, readKnown(db));
}

type StoredRow = ReturnType<typeof readRows>[number];

/** Every transaction rules may change, the newest first: neither deleted nor split, nor a part. */
export function readRows(db: Db, ids?: string[]) {
  const { id, date, accountId, amount, categoryId, notes } = transactions;
  const { reviewed, excludeFromPlan, excludeFromReports, derivedExclusions } = transactions;
  const { manualFields, importBatchId, parentId, deletedAt } = transactions;
  // Rules see no more of it, and reading very long ones whole would take seconds.
  const originalDescription = sql<
    string | null
  >`substr(${transactions.originalDescription}, 1, ${longestText})`;
  const splits = db
    .select({ id: parentId })
    .from(transactions)
    .where(and(isNotNull(parentId), isNull(deletedAt)));
  const rows = db
    .select({
      ...{ id, date, accountId, amount, originalDescription, categoryId, notes, reviewed },
      ...{ excludeFromPlan, excludeFromReports, derivedExclusions, manualFields, importBatchId },
      payeeName: payees.name,
      currency: accounts.currency,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(isNull(parentId), isNull(deletedAt), sql`${id} not in ${splits}`, ids && inIds(id, ids)),
    )
    .orderBy(desc(date), desc(id))
    .all();
  const tagsOf = Map.groupBy(
    db
      .select()
      .from(transactionTags)
      .where(ids && inIds(transactionTags.transactionId, ids))
      .all(),
    ({ transactionId }) => transactionId,
  );
  const links = readTransfers(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({
    ...row,
    tagIds: (tagsOf.get(row.id) ?? []).map(({ tagId }) => tagId),
    isManual: row.originalDescription === null && row.importBatchId === null,
    isLinked: links.has(row.id),
  })) satisfies RuleRow[];
}

interface Match {
  row: StoredRow;
  outcome: RuleOutcome;
}

const hasChange = ({ outcome }: Match) => Object.keys(outcome.changes).length > 0;

/**
 * Which rules match each row, down to one that stops. A rule that takes too long matches nothing at
 * all, not just the rows it did not get to, and `onSlow` says what else that means. The one in
 * `only` gets its share of the time whatever the others took, so it is never refused because of them.
 */
export async function findRules(
  book: RuleBook,
  rows: RuleRow[],
  onSlow: (ruleId: string) => void,
  { only, signal }: { only?: string; signal?: AbortSignal } = {},
): Promise<ReadyRule[][]> {
  const work: Work = { done: 0 };
  const making: Work = { done: 0 };
  const texts = rows.map((row) => textsOf(row, making));
  const matching = rows.map((): ReadyRule[] => []);
  const isStopped = new Uint8Array(rows.length);
  let pause = slice;
  for (const rule of book.rules) {
    // What is left for all of them, and always enough for a rule that asks nothing special.
    const left = rule.id === only ? mostForRule : Math.min(mostForRule, mostForAll - work.done);
    const most = work.done + Math.max(slice, left);
    const own: number[] = [];
    let isSlow = false;
    for (let index = 0; index < rows.length && !isSlow; index++) {
      if (isStopped[index]) continue;
      const [row, text] = [rows[index] as RuleRow, texts[index] as ReturnType<typeof textsOf>];
      if (rule.matches(row, text, work)) own.push(index);
      if (work.done > most) isSlow = true;
      else if (work.done + making.done > pause) {
        await breathe();
        // Nobody waits for the answer any more.
        if (signal?.aborted) fail(409, 'This was stopped', { code: 'stopped' });
        pause = work.done + making.done + slice;
      }
    }
    if (isSlow) {
      onSlow(rule.id);
      continue;
    }
    for (const index of own) {
      matching[index]?.push(rule);
      if (rule.stops) isStopped[index] = 1;
    }
    // Those further down decide nothing about it.
    if (rule.id === only) break;
  }
  return matching;
}

/** Call it before deciding on a row, with how many rules match it. */
function turnsForOthers() {
  let decided = 0;
  return async (matching: number) => {
    decided += 20 + matching;
    if (decided <= decidedInSlice) return;
    decided = 0;
    await breathe();
  };
}

interface Found {
  matches: Match[];
  changing: Match[];
  /** The same for the same changes to the same transactions, and for nothing else. */
  token: string;
  /** What was left out. */
  slowRuleIds: string[];
}

/**
 * What the rules would do with these rows. A rule that takes too long is left out, so that it does
 * not stand in the way of the others, unless it is the one that was asked for.
 */
async function findMatches(
  db: Db,
  book: RuleBook,
  rows: StoredRow[],
  { ruleId, overwriteManual }: Run,
  signal?: AbortSignal,
): Promise<Found> {
  const slowRuleIds: string[] = [];
  const onSlow = (slowId: string) => {
    if (slowId === ruleId) refuseSlow(db, slowId);
    slowRuleIds.push(slowId);
  };
  const matching = await findRules(book, rows, onSlow, { only: ruleId, signal });
  const letOthers = turnsForOthers();
  const matches: Match[] = [];
  const hash = createHash('sha256').update(JSON.stringify([overwriteManual, slowRuleIds]));
  for (const [index, row] of rows.entries()) {
    const rulesOf = matching[index] ?? [];
    await letOthers(rulesOf.length);
    const outcome = decide(book, row, rulesOf, { overwriteManual, only: ruleId });
    if (!outcome) continue;
    const match = { row, outcome };
    matches.push(match);
    // The row too: what is replaced is as much a part of the change as what comes instead.
    if (hasChange(match)) hash.update(JSON.stringify([row, outcome.set, outcome.changes]));
  }
  const changing = matches.filter(hasChange);
  return { matches, changing, token: hash.digest('base64url'), slowRuleIds };
}

/** Refuses a run of a rule that takes too long by itself. */
function refuseSlow(db: Db, ruleId: string): never {
  const name = db.select().from(rules).where(eq(rules.id, ruleId)).get()?.name;
  return fail(
    422,
    `${name ? `“${name}”` : 'This rule'} takes too long to look through your transactions. Use fewer or shorter patterns, or plain words.`,
    { code: 'rule_too_slow', details: { ruleId } },
  );
}

/**
 * Works something out while other requests are answered, and then writes it if nothing at all was
 * written in between. Otherwise it starts over.
 */
async function writeUnchanged<Plan, Result>(
  db: Db,
  workOut: () => Promise<Plan>,
  write: (tx: Db, plan: Plan) => Result,
): Promise<Result> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = versionOf(db);
    const plan = await workOut();
    const written = db.transaction((tx) =>
      versionOf(tx) === before ? { result: write(tx, plan) } : null,
    );
    if (written) return written.result;
  }
  return refuseOutdated();
}

/** Different after every write, whether through this connection or another. */
const versionOf = (db: Db) =>
  JSON.stringify(db.get(sql`select total_changes(), data_version from pragma_data_version`));

const refuseOutdated = () =>
  fail(409, 'Something changed since this preview. Look at it again first.', {
    code: 'preview_outdated',
  });

function countsOf(matches: Match[], changing: Match[]): RuleRunCounts {
  const isKept = ({ outcome }: Match) => outcome.kept.length > 0;
  const partly = changing.filter(isKept).length;
  const kept = matches.filter(isKept).length - partly;
  const [matched, changed] = [matches.length, changing.length];
  return { matched, changed, partly, kept, unchanged: matched - changed - kept };
}

export async function previewRules(
  db: Db,
  { draft, ...run }: Run & { draft?: RuleCreate },
  /** Of the request, so that a preview stops when whoever asked for it has left. */
  signal?: AbortSignal,
): Promise<RulePreview> {
  const ruleId = run.ruleId ?? (draft && draftId);
  const book = readBook(db, { ruleId: run.ruleId, draft });
  const rows = readRows(db);
  const found = await findMatches(db, book, rows, { ...run, ruleId }, signal);
  const { matches, changing, token, slowRuleIds } = found;
  const others = matches.filter((match) => !hasChange(match));
  return {
    ...countsOf(matches, changing),
    ...{ token, slowRuleIds },
    samples: [...changing.slice(0, mostSamples), ...others.slice(0, mostSamples)]
      .slice(0, mostSamples)
      .map(({ row, outcome: { set: _, ...outcome } }) => ({
        ...{ transactionId: row.id, date: row.date, accountId: row.accountId },
        ...{ currency: row.currency, amount: row.amount, payeeName: row.payeeName },
        ...{ originalDescription: row.originalDescription, categoryId: row.categoryId },
        ...outcome,
      })),
  };
}

/**
 * Makes the changes of a preview, all or none. It refuses when they would no longer be the same,
 * because a transaction or a rule has changed since. Give `changedIds` to `transactions.changed`.
 */
export function applyRules(
  db: Db,
  { token, ...run }: Run & { token: string },
): Promise<{ counts: RuleRunCounts; changedIds: string[] }> {
  return writeUnchanged(
    db,
    async () => {
      const found = await findMatches(db, readBook(db, run), readRows(db), run);
      if (found.token !== token) refuseOutdated();
      return found;
    },
    (tx, { matches, changing }) => ({
      counts: countsOf(matches, changing),
      changedIds: write(tx, changing, run),
    }),
  );
}

/** Runs the rules for entries by hand over what the owner has just added. */
export async function runOnNew(db: Db, ids: string[]) {
  const run = { overwriteManual: false };
  await writeUnchanged(
    db,
    () => findMatches(db, readBook(db), readRows(db, ids), run),
    (tx, { changing, slowRuleIds }) => {
      slowRuleIds.forEach(logSlow);
      write(tx, changing, run);
    },
  );
}

const logSlow = (ruleId: string) => console.warn(`Rule ${ruleId} took too long and was left out`);

/** Writes what differs from row to row together, so it does not take longer with more rules. */
function write(db: Db, changing: Match[], { overwriteManual }: Run): string[] {
  const payeeIds = new Map<string, string>();
  const payeeId = (name: string) => {
    const id = payeeIds.get(name) ?? payeeIdFor(db, name);
    payeeIds.set(name, id);
    return id;
  };
  const list = changing.map(({ row: { id }, outcome }): OwnChanges => {
    const { payeeName, excludeFromPlan, excludeFromReports, ...others } = outcome.set;
    const changes = { ...others, ...(payeeName && { payeeId: payeeId(payeeName) }) };
    if (excludeFromPlan === undefined && excludeFromReports === undefined) return { id, changes };
    return { id, changes, exclusions: { excludeFromPlan, excludeFromReports } };
  });
  updateEach(db, list, 'rule', { overwriteManual });
  countUses(
    db,
    changing.flatMap(({ outcome }) => rulesBehind(outcome.by)),
  );
  return changing.map(({ row }) => row.id);
}

/** Notes for each rule how many transactions it decided something about. */
export function countUses(db: Db, ruleIds: string[]) {
  const lastMatchedAt = new Date().toISOString();
  for (const [id, uses] of Map.groupBy(ruleIds, (id) => id)) {
    db.update(rules)
      .set({
        matchCount: sql`${rules.matchCount} + ${uses.length}`,
        lastMatchedAt,
        updatedAt: sql`${rules.updatedAt}`,
      })
      .where(eq(rules.id, id))
      .run();
  }
}

/** What the first rule to name an exclusion says about it, unless the owner has chosen it. */
function namedExclusions(matching: ReadyRule[], { manualFields = [] }: DraftTransaction) {
  const named: NonNullable<DraftTransaction['ruleExclusions']> = {};
  for (const field of exclusionFields.filter((field) => !manualFields.includes(field))) {
    const value = matching.find(({ actions }) => actions[field] !== undefined)?.actions[field];
    if (value !== undefined) named[field] = value;
  }
  return Object.keys(named).length > 0 ? named : undefined;
}

/**
 * Runs the rules over rows on their way in and changes the drafts. Nothing is saved or counted. A
 * rule that takes too long is left out for all of them, so that an import never waits for it, and
 * its id goes in `slowRuleIds`.
 */
export async function runOnDrafts(
  db: Db,
  drafts: DraftTransaction[],
  slowRuleIds: string[] = [],
  /** Other rules than those there are, to see what they would do. */
  book = readBook(db),
): Promise<void> {
  const tree = readCategoryTree(db);
  const rows = drafts.map((draft): RuleRow => {
    const { categoryId = null, notes = null, reviewed = false, tagIds, manualFields = [] } = draft;
    const { derivedExclusions, ...usual } = defaultExclusions(tree, categoryId);
    return {
      ...{ accountId: draft.accountId, amount: draft.amount, payeeName: draft.payeeName },
      ...{ originalDescription: draft.originalDescription, categoryId, tagIds, notes, reviewed },
      excludeFromPlan: draft.excludeFromPlan ?? usual.excludeFromPlan,
      excludeFromReports: draft.excludeFromReports ?? usual.excludeFromReports,
      derivedExclusions: derivedExclusions.filter((field) => draft[field] === undefined),
      ...{ manualFields, isManual: false, isLinked: false, isDraft: true },
    };
  });
  const matching = await findRules(book, rows, (ruleId) => {
    slowRuleIds.push(ruleId);
    logSlow(ruleId);
  });
  const letOthers = turnsForOthers();
  for (const [index, draft] of drafts.entries()) {
    const rulesOf = matching[index] ?? [];
    await letOthers(rulesOf.length);
    const outcome = decide(book, rows[index] as RuleRow, rulesOf);
    draft.ruleExclusions = namedExclusions(rulesOf, draft);
    draft.ruleIds = outcome ? rulesBehind(outcome.by) : [];
    if (!outcome) continue;
    const { addTagIds = [], ...values } = outcome.set;
    Object.assign(draft, values, values.categoryId && { categorySource: 'rule' });
    draft.tagIds = [...draft.tagIds, ...addTagIds];
    // What the draft says about an exclusion wins when it is saved, so it must not be outdated.
    const isGiven = (field: ExclusionField) => draft[field] !== undefined;
    for (const field of exclusionFields.filter(isGiven)) {
      draft[field] = outcome.changes[field] ?? draft[field];
    }
  }
}
