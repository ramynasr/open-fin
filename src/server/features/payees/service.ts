import { and, count, eq, isNotNull, isNull, max } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories, payees, transactions } from '../../../db/schema/index.ts';
import { named } from '../../../shared/names.ts';
import type { PayeeItem, PayeeUpdate } from '../../../shared/payees.ts';
import type { MergeRequest, Usage } from '../../../shared/records.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { refuseTakenName } from '../../lib/names.ts';
import { reassignPayee, renamePayeeInRules } from '../../lib/reassign.ts';
import { readUsage } from '../../lib/usage.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

const find = (db: Db, id: string) =>
  db.select().from(payees).where(eq(payees.id, id)).get() ?? fail(404, 'No such payee');

export function listPayees(db: Db): PayeeItem[] {
  const { id, name, defaultCategoryId } = payees;
  return db
    .select({
      ...{ id, name, defaultCategoryId },
      usageCount: count(transactions.id),
      lastUsed: max(transactions.date),
    })
    .from(payees)
    .leftJoin(
      transactions,
      and(
        eq(transactions.payeeId, id),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .groupBy(id)
    .all()
    .sort((a, b) => compare(a.name, b.name));
}

export function updatePayee(db: Db, id: string, { name, defaultCategoryId }: PayeeUpdate) {
  db.transaction((tx) => {
    const payee = find(tx, id);
    if (defaultCategoryId) {
      const category = tx.select().from(categories).where(eq(categories.id, defaultCategoryId));
      if (!category.get()) fail(422, 'No such category', { code: 'no_such_category' });
    }
    if (name !== undefined) {
      refuseTakenName(tx, payees, name, { self: payee });
      renamePayeeInRules(tx, payee.name, named(name).name);
    }
    const updatedAt = new Date().toISOString();
    tx.update(payees)
      .set({ defaultCategoryId, ...(name !== undefined && named(name)), updatedAt })
      .where(eq(payees.id, id))
      .run();
  });
}

export function readPayeeUsage(db: Db, id: string): Usage {
  find(db, id);
  return readUsage(db, 'payee', id);
}

/**
 * Without `toId` the payees are deleted. Their transactions stay, and are left without a payee: what
 * lists them shows the bank's own text instead, which nothing ever changes.
 *
 * Returns the ids for `emit('transactions.changed')`.
 */
export function replacePayees(db: Db, fromIds: MergeRequest['fromIds'], toId?: string): string[] {
  return db.transaction((tx) => {
    if (toId && !find(tx, toId).defaultCategoryId) {
      const donor = tx
        .select()
        .from(payees)
        .where(and(inIds(payees.id, fromIds), isNotNull(payees.defaultCategoryId)))
        .get();
      const defaultCategoryId = donor?.defaultCategoryId ?? null;
      tx.update(payees).set({ defaultCategoryId }).where(eq(payees.id, toId)).run();
    }
    const changed = fromIds.flatMap((id) => {
      find(tx, id);
      const ids = reassignPayee(tx, id, toId ?? null);
      tx.delete(payees).where(eq(payees.id, id)).run();
      return ids;
    });
    return [...new Set(changed)];
  });
}
