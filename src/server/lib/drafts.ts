import { and, isNull } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { transactions } from '../../db/schema/index.ts';
import { type ExclusionField, exclusionFields, type ManualField } from '../../shared/lists.ts';
import { readTransfers } from '../features/transactions/links.ts';
import type { DraftTransaction } from './hooks.ts';
import { inIds } from './in-ids.ts';
import { type OwnChanges, updateEach } from './transactions.ts';

/**
 * For a draft that turns out to be a transaction that is there already, such as a pending one that
 * has cleared: gives that transaction what the file and the rules say about it. It ends as a new row
 * with the same draft would, except that it keeps what it has. A category only fills an empty one,
 * and then as whose it is, the file's or a rule's; a side of a linked transfer gets none. Tags are
 * added. What is set by hand stays, on the transaction as well as on the draft, and splits are left
 * alone.
 *
 * Call it in the database transaction of the import, after writing what the owner chose. It does not
 * write the payee and the note, which do not say whether they come from a rule. Returns the rules to
 * count, which are none when they changed nothing.
 */
export const fillFromDraft = (db: Db, transactionId: string, draft: DraftTransaction): string[] =>
  fillFromDrafts(db, [{ id: transactionId, draft }]);

/** `fillFromDraft` for the matches of a whole file, each transaction once, in few statements. */
export function fillFromDrafts(
  db: Db,
  matches: { id: string; draft: DraftTransaction }[],
): string[] {
  const ids = matches.map(({ id }) => id);
  const found = db.select().from(transactions).where(inIds(transactions.id, ids)).all();
  const rows = new Map(found.map((row) => [row.id, row]));
  const splits = readSplits(db, ids);
  const linked = readTransfers(db, ids);
  const [asImport, asRule]: [OwnChanges[], OwnChanges[]] = [[], []];
  for (const { id, draft } of matches) {
    const { categoryId, categorySource, tagIds, reviewed, ruleExclusions } = draft;
    const row = rows.get(id);
    if (!row || row.parentId || splits.has(id)) continue;
    const isChosen = (field: ManualField) => !!draft.manualFields?.includes(field);
    const isOpen = (field: ManualField) => !isChosen(field) && !row.manualFields.includes(field);
    const takesCategory =
      row.categoryId === null && !!categoryId && isOpen('category') && !linked.has(id);
    // An exclusion on the draft may only be there because of its category, so it needs that category.
    const isOfDraft = isChosen('category') || takesCategory || (!row.categoryId && !categoryId);
    const { excludeFromPlan, excludeFromReports } = draft;
    const given = isOfDraft ? { excludeFromPlan, excludeFromReports } : {};
    const exclusionsIn = (values: Partial<Record<ExclusionField, boolean>>) =>
      Object.fromEntries(exclusionFields.filter(isOpen).map((field) => [field, values[field]]));

    const isOfRule = categorySource === 'rule';
    const category = takesCategory && { categoryId };
    if (!isOfRule) {
      asImport.push({ id, changes: { ...category }, exclusions: exclusionsIn(given) });
    }
    const changes = {
      ...(isOfRule && category),
      ...(isOpen('tags') && { addTagIds: tagIds }),
      ...(isOpen('reviewed') && { reviewed }),
    };
    asRule.push({ id, changes, exclusions: exclusionsIn({ ...given, ...ruleExclusions }) });
  }
  return db.transaction((tx) => {
    updateEach(tx, asImport, 'import');
    const changed = new Set(updateEach(tx, asRule, 'rule'));
    return matches.flatMap(({ id, draft }) => (changed.has(id) ? (draft.ruleIds ?? []) : []));
  });
}

const readSplits = (db: Db, ids: string[]) =>
  new Set(
    db
      .selectDistinct({ id: transactions.parentId })
      .from(transactions)
      .where(and(inIds(transactions.parentId, ids), isNull(transactions.deletedAt)))
      .all()
      .map((part) => part.id),
  );
