import { createHash } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  rules,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import {
  draftId,
  prepareRules,
  type RuleBook,
  type RuleCreate,
  type RuleOutcome,
  type RulePreview,
  type RuleRow,
  type RuleRunCounts,
  rulesBehind,
  runRules,
} from '../../../shared/rules.ts';
import { defaultExclusions, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import type { DraftTransaction } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { readTransfers } from '../transactions/links.ts';
import { readKnown, readStored } from './service.ts';

const mostSamples = 25;

interface Run {
  ruleId?: string;
  overwriteManual: boolean;
}

/** The rules that are on, and the one that was asked for also when it is off. */
function readBook(db: Db, { ruleId, draft }: { ruleId?: string; draft?: RuleCreate } = {}) {
  const stored = readStored(db).filter(({ id, enabled }) => enabled || id === ruleId);
  if (ruleId && !stored.some(({ id }) => id === ruleId)) fail(404, 'No such rule');
  const wanted = stored.map((rule) => (draft && rule.id === ruleId ? { ...rule, ...draft } : rule));
  const added = draft && !ruleId ? [{ ...draft, id: draftId }] : [];
  const all = draft?.place === 'first' ? [...added, ...wanted] : [...wanted, ...added];
  return prepareRules(all, readKnown(db));
}

type StoredRow = ReturnType<typeof readRows>[number];

/** Every transaction rules may change, the newest first: neither deleted nor split, nor a part. */
function readRows(db: Db, ids?: string[]) {
  const { id, date, accountId, amount, originalDescription, categoryId, notes } = transactions;
  const { reviewed, excludeFromPlan, excludeFromReports, derivedExclusions } = transactions;
  const { manualFields, importBatchId, parentId, deletedAt } = transactions;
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

const findMatches = (book: RuleBook, rows: StoredRow[], { ruleId, overwriteManual }: Run) =>
  rows.flatMap((row): Match[] => {
    const outcome = runRules(book, row, { overwriteManual, only: ruleId });
    return outcome ? [{ row, outcome }] : [];
  });

/** The same for the same changes to the same transactions, and for nothing else. */
function tokenOf(changing: Match[]): string {
  const hash = createHash('sha256');
  for (const { row, outcome } of changing) hash.update(JSON.stringify([row.id, outcome.set]));
  return hash.digest('base64url');
}

function countsOf(matches: Match[], changing: Match[]): RuleRunCounts {
  const isKept = ({ outcome }: Match) => outcome.kept.length > 0;
  const partly = changing.filter(isKept).length;
  const kept = matches.filter(isKept).length - partly;
  const [matched, changed] = [matches.length, changing.length];
  return { matched, changed, partly, kept, unchanged: matched - changed - kept };
}

export function previewRules(db: Db, { draft, ...run }: Run & { draft?: RuleCreate }): RulePreview {
  const only = run.ruleId ?? (draft && draftId);
  const book = readBook(db, { ruleId: run.ruleId, draft });
  const matches = findMatches(book, readRows(db), { ...run, ruleId: only });
  const changing = matches.filter(hasChange);
  const others = matches.filter((match) => !hasChange(match));
  return {
    ...countsOf(matches, changing),
    token: tokenOf(changing),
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
): { counts: RuleRunCounts; changedIds: string[] } {
  return db.transaction((tx) => {
    const matches = findMatches(readBook(tx, run), readRows(tx), run);
    const changing = matches.filter(hasChange);
    if (tokenOf(changing) !== token) {
      fail(409, 'Something changed since this preview. Look at it again first.', {
        code: 'preview_outdated',
      });
    }
    return { counts: countsOf(matches, changing), changedIds: write(tx, changing, run) };
  });
}

/** Runs the rules for entries by hand over what the owner has just added. */
export function runOnNew(db: Db, ids: string[]) {
  db.transaction((tx) => {
    const run = { overwriteManual: false };
    const matches = findMatches(readBook(tx), readRows(tx, ids), run);
    write(tx, matches.filter(hasChange), run);
  });
}

/** Rows that change alike are written together, so it takes about as long as the rules are many. */
function write(db: Db, changing: Match[], { overwriteManual }: Run): string[] {
  const change = (ids: string[], values: Parameters<typeof updateTransactions>[2]) =>
    Object.keys(values).length > 0 &&
    updateTransactions(db, ids, values, 'rule', { overwriteManual });
  for (const alike of Map.groupBy(changing, ({ outcome }) =>
    JSON.stringify(outcome.set),
  ).values()) {
    const ids = alike.map(({ row }) => row.id);
    const { payeeName, excludeFromPlan, excludeFromReports, ...others } =
      alike[0]?.outcome.set ?? {};
    change(ids, { ...others, ...(payeeName && { payeeId: payeeIdFor(db, payeeName) }) });
    // After the category, whose own exclusions these replace.
    change(ids, {
      ...(excludeFromPlan !== undefined && { excludeFromPlan }),
      ...(excludeFromReports !== undefined && { excludeFromReports }),
    });
  }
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

/** Runs the rules over rows on their way in and changes the drafts. Nothing is saved or counted. */
export function runOnDrafts(db: Db, drafts: DraftTransaction[]) {
  const book = readBook(db);
  const tree = readCategoryTree(db);
  for (const draft of drafts) {
    const { categoryId = null, notes = null, reviewed = false, tagIds } = draft;
    const usual = defaultExclusions(tree, categoryId);
    const { excludeFromPlan, excludeFromReports } = draft;
    const given = { excludeFromPlan, excludeFromReports };
    const outcome = runRules(book, {
      ...{ accountId: draft.accountId, amount: draft.amount, payeeName: draft.payeeName },
      ...{ originalDescription: draft.originalDescription, categoryId, tagIds, notes, reviewed },
      excludeFromPlan: given.excludeFromPlan ?? usual.excludeFromPlan,
      excludeFromReports: given.excludeFromReports ?? usual.excludeFromReports,
      derivedExclusions: usual.derivedExclusions.filter((field) => given[field] === undefined),
      ...{ manualFields: [], isManual: false, isLinked: false },
    });
    draft.ruleIds = outcome ? rulesBehind(outcome.by) : [];
    if (!outcome) continue;
    const { addTagIds = [], ...values } = outcome.set;
    Object.assign(draft, values, values.categoryId && { categorySource: 'rule' });
    draft.tagIds = [...tagIds, ...addTagIds];
  }
}
