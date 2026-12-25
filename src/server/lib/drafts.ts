import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { transactions } from '../../db/schema/index.ts';
import { type ExclusionField, exclusionFields, type ManualField } from '../../shared/lists.ts';
import { readTransfers } from '../features/transactions/links.ts';
import type { DraftTransaction } from './hooks.ts';
import { updateEach } from './transactions.ts';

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
export function fillFromDraft(db: Db, transactionId: string, draft: DraftTransaction): string[] {
  const { categoryId, categorySource, tagIds, reviewed, ruleIds = [], ruleExclusions } = draft;
  const row = db.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row || row.parentId || hasParts(db, transactionId)) return [];
  const isChosen = (field: ManualField) => !!draft.manualFields?.includes(field);
  const isOpen = (field: ManualField) => !isChosen(field) && !row.manualFields.includes(field);
  const isLinked = readTransfers(db, [transactionId]).has(transactionId);
  const takesCategory = row.categoryId === null && !!categoryId && isOpen('category') && !isLinked;
  // An exclusion on the draft may only be there because of its category, so it needs that category.
  const isOfDraft = isChosen('category') || takesCategory || (!row.categoryId && !categoryId);
  const { excludeFromPlan, excludeFromReports } = draft;
  const given = isOfDraft ? { excludeFromPlan, excludeFromReports } : {};
  const exclusionsIn = (values: Partial<Record<ExclusionField, boolean>>) =>
    Object.fromEntries(exclusionFields.filter(isOpen).map((field) => [field, values[field]]));

  return db.transaction((tx) => {
    const id = transactionId;
    const isOfRule = categorySource === 'rule';
    const category = takesCategory && { categoryId };
    if (!isOfRule) {
      updateEach(tx, [{ id, changes: { ...category }, exclusions: exclusionsIn(given) }], 'import');
    }
    const changes = {
      ...(isOfRule && category),
      ...(isOpen('tags') && { addTagIds: tagIds }),
      ...(isOpen('reviewed') && { reviewed }),
    };
    const exclusions = exclusionsIn({ ...given, ...ruleExclusions });
    return updateEach(tx, [{ id, changes, exclusions }], 'rule').length > 0 ? ruleIds : [];
  });
}

const hasParts = (db: Db, id: string) =>
  !!db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.parentId, id), isNull(transactions.deletedAt)))
    .get();
