import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories, payees } from '../../../db/schema/index.ts';
import { named, nameKey } from '../../../shared/names.ts';
import type { PayeeItem, PayeesDelete, PayeeUpdate } from '../../../shared/payees.ts';
import type { AdjustedFilter, MergeRequest, Usage } from '../../../shared/records.ts';
import { fail } from '../../lib/errors.ts';
import { refuseTakenName } from '../../lib/names.ts';
import { reassignPayee, rememberName, renamePayeeInRules } from '../../lib/reassign.ts';
import { countByPayee, countInBin, readUsage, usedPayees } from '../../lib/usage.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

const find = (db: Db, id: string) =>
  db.select().from(payees).where(eq(payees.id, id)).get() ?? fail(404, 'No such payee');

export function listPayees(db: Db): PayeeItem[] {
  const { id, name, defaultCategoryId } = payees;
  const uses = countByPayee(db);
  const binned = countInBin(db);
  const used = usedPayees(db);
  return db
    .select({ id, name, defaultCategoryId })
    .from(payees)
    .all()
    .map((payee) => {
      const { count = 0, lastUsed = null } = uses.get(payee.id) ?? {};
      const inBin = binned.get(payee.id) ?? 0;
      return { ...payee, usageCount: count, inBin, isUsed: used.has(payee.id), lastUsed };
    })
    .sort((a, b) => compare(a.name, b.name));
}

export function updatePayee(db: Db, id: string, { name, defaultCategoryId }: PayeeUpdate) {
  db.transaction((tx) => {
    const payee = find(tx, id);
    if (defaultCategoryId) {
      const category = tx.select().from(categories).where(eq(categories.id, defaultCategoryId));
      if (!category.get()) fail(422, 'No such category', { code: 'no_such_category' });
    }
    const isOther = name !== undefined && name !== payee.name;
    // A form sends the name as it is too, which can be from when the space between words counted.
    if (isOther) {
      refuseTakenName(tx, payees, name, { self: payee });
      renamePayeeInRules(tx, payee.name, named(name).name);
      if (nameKey(name) !== payee.nameKey) rememberName(tx, id, payee.nameKey);
    }
    const updatedAt = new Date().toISOString();
    tx.update(payees)
      .set({ defaultCategoryId, ...(isOther && named(name)), updatedAt })
      .where(eq(payees.id, id))
      .run();
  });
}

export function readPayeeUsage(db: Db, id: string): Usage {
  find(db, id);
  return readUsage(db, 'payee', id);
}

/** The default category of the payee used most, among those that have one. Of equals, the first. */
function mostUsedDefault(db: Db, ids: string[]): string | null {
  const uses = countByPayee(db);
  const byUse = ids
    .map((id) => ({ ...find(db, id), count: uses.get(id)?.count ?? 0 }))
    .filter(({ defaultCategoryId }) => defaultCategoryId !== null)
    .sort((a, b) => b.count - a.count);
  return byUse[0]?.defaultCategoryId ?? null;
}

/**
 * Without `toId` the payees are deleted. Their transactions stay, and are left without a payee: what
 * lists them shows the bank's own text instead, which nothing ever changes.
 *
 * Returns the ids for `emit('transactions.changed')`.
 */
export function replacePayees(
  db: Db,
  fromIds: MergeRequest['fromIds'],
  toId?: string,
  adjusted: AdjustedFilter[] = [],
): string[] {
  return db.transaction((tx) => {
    if (toId && !find(tx, toId).defaultCategoryId) {
      const defaultCategoryId = mostUsedDefault(tx, fromIds);
      tx.update(payees).set({ defaultCategoryId }).where(eq(payees.id, toId)).run();
    }
    const changed = fromIds.flatMap((id) => {
      find(tx, id);
      const ids = reassignPayee(tx, id, toId ?? null, adjusted);
      tx.delete(payees).where(eq(payees.id, id)).run();
      return ids;
    });
    return [...new Set(changed)];
  });
}

/**
 * Deletes a payee, unless more transactions in the bin have it than the owner was told of: those come back
 * without it. Returns the ids as `replacePayees`.
 */
export function deletePayee(db: Db, id: string, toldInBin: number): string[] {
  return db.transaction((tx) => {
    const { name } = find(tx, id);
    const inBin = countInBin(tx).get(id) ?? 0;
    if (inBin > toldInBin) {
      const which = inBin === 1 ? 'a transaction' : `${inBin} transactions`;
      const message = `“${name}” has ${which} in the bin, which would come back without a payee. Confirm that first.`;
      fail(409, message, { code: 'in_use' });
    }
    return replacePayees(tx, [id]);
  });
}

/**
 * Deletes payees that no transaction has, except in the bin, and there no more of them than the owner was
 * told of. Returns the ids as `replacePayees`.
 */
export function deletePayees(db: Db, request: PayeesDelete): string[] {
  const { onlyUnused, usedIds } = request;
  const ids = [...new Set(request.ids)];
  return db.transaction((tx) => {
    const counts = onlyUnused ? new Map() : countByPayee(tx);
    const told = new Set(onlyUnused ? [] : usedIds);
    const uses = onlyUnused || usedIds ? usedPayees(tx) : new Set();
    const used = ids.find((id) => counts.has(id) || (uses.has(id) && !told.has(id)));
    if (used) {
      const why = counts.has(used) ? 'has transactions' : 'is in use';
      const message = `“${find(tx, used).name}” ${why} by now, so none is deleted`;
      fail(409, message, { code: 'in_use' });
    }
    const binned = countInBin(tx);
    const inBin = ids.reduce((sum, id) => sum + (binned.get(id) ?? 0), 0);
    if (inBin > request.inBin) {
      const which = inBin === 1 ? '1 transaction' : `${inBin} transactions`;
      const message = `${which} in the bin would come back without a payee by now, so none is deleted`;
      fail(409, message, { code: 'in_use' });
    }
    return replacePayees(tx, ids);
  });
}
