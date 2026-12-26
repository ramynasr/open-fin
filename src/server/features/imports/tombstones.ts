import type { Db } from '../../../db/client.ts';
import {
  accounts,
  importTombstones,
  transactionExternalIds,
  type transactions,
} from '../../../db/schema/index.ts';
import { inIds } from '../../lib/in-ids.ts';
import { inGroups } from './commit.ts';
import { contentSource } from './known.ts';

type Row = typeof transactions.$inferSelect;
export type NewTombstone = typeof importTombstones.$inferInsert;
type KnownId = Pick<
  typeof transactionExternalIds.$inferSelect,
  'accountId' | 'source' | 'externalId' | 'transactionId'
>;

/**
 * What an import has to remember of transactions that go for good: all that a bank or a file knew them
 * by. Read it before they go. One that neither ever had gives none. `fingerprint` is the content key
 * to remember, which need not be that of the row, and `given` are ids besides the stored ones.
 */
export function tombstonesOf(
  db: Db,
  gone: { row: Row; fingerprint: string | null }[],
  given: KnownId[] = [],
): NewTombstone[] {
  const known = transactionExternalIds;
  const isTheirs = inIds(
    known.transactionId,
    gone.map(({ row }) => row.id),
  );
  const stored: KnownId[] = db.select().from(known).where(isTheirs).orderBy(known.createdAt).all();
  const byRow = Map.groupBy([...stored, ...given], ({ transactionId }) => transactionId);
  const accountIds = readAccountIds(db);
  return gone.flatMap(({ row, fingerprint }) => {
    const own = byRow.get(row.id) ?? [];
    const [content, bankIds] = [
      own.filter(({ source }) => source === contentSource),
      own.filter(({ source }) => source !== contentSource),
    ];
    const prints = [
      ...(fingerprint ? [fingerprint] : []),
      ...content.map(({ externalId }) => externalId),
    ];
    // One for each time the bank reported it, all of one row, which hides one purchase and no more.
    return Array.from({ length: Math.max(prints.length, bankIds.length) }, (_, index) => {
      const { accountId = '', source, externalId } = bankIds[index] ?? {};
      return {
        // It can have come from an account that is gone.
        accountId: accountIds.has(accountId) ? accountId : row.accountId,
        ...{ rowId: row.id, source, externalId, fingerprint: prints[index] },
      };
    });
  });
}

export const readAccountIds = (db: Db) =>
  new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .all()
      .map(({ id }) => id),
  );

export const saveTombstones = (db: Db, tombstones: NewTombstone[]) =>
  inGroups(tombstones, (some) => db.insert(importTombstones).values(some).run());
