import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { transactions } from '../../db/schema/index.ts';
import type { DraftTransaction } from './hooks.ts';
import { updateEach } from './transactions.ts';

/**
 * For a draft that turns out to be a transaction that is there already, such as a pending one that
 * has cleared: gives that transaction what the rules decided. A category only fills an empty one, so
 * what rules chose the first time stays. Tags are added unless the owner has changed the tags, and
 * the rest leaves alone what is set by hand.
 *
 * It does not write the payee and the note, which do not say whether they come from a rule. Call it
 * in the database transaction of the import and before writing those. Returns the rules to count.
 */
export function fillFromRules(db: Db, transactionId: string, draft: DraftTransaction): string[] {
  const { ruleIds = [], categoryId, categorySource, tagIds, reviewed } = draft;
  const row = db.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row || ruleIds.length === 0) return [];
  const takesCategory = row.categoryId === null && categorySource === 'rule';
  const { excludeFromPlan, excludeFromReports } = draft;
  const changes = {
    ...(takesCategory && { categoryId }),
    ...(!row.manualFields.includes('tags') && { addTagIds: tagIds }),
    reviewed,
  };
  const exclusions = { excludeFromPlan, excludeFromReports };
  const changed = updateEach(db, [{ id: transactionId, changes, exclusions }], 'rule');
  return changed.length > 0 ? ruleIds : [];
}
