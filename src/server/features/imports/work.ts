import { createHash } from 'node:crypto';
import { asc, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { attachments, transactions, transactionTags } from '../../../db/schema/index.ts';
import { entriesNaming } from '../../lib/goals.ts';
import { inIds } from '../../lib/in-ids.ts';
import { refundsNaming } from '../refunds/read.ts';
import { readTransfers } from '../transactions/links.ts';

/**
 * Stands for all that the owner can have worked on in each of these transactions: its fields, tags,
 * parts, files and links, also those from entries of goals and from refunds. Two that are the same say that nothing was
 * changed in between. Marking one as reviewed is no work that would be lost, and an occurrence is found
 * again. `asRestored` reads deleted ones as they would be back: then deleting them is no work either.
 */
export function readWork(db: Db, ids: string[], { asRestored = false } = {}): Map<string, string> {
  const rows = db
    .select()
    .from(transactions)
    .where(or(inIds(transactions.id, ids), inIds(transactions.parentId, ids)))
    .orderBy(asc(transactions.id))
    .all();
  const all = rows.map((row) => row.id);
  const links = readTransfers(db, all, { withDeleted: asRestored });
  const tags = db
    .select()
    .from(transactionTags)
    .where(inIds(transactionTags.transactionId, all))
    .orderBy(asc(transactionTags.tagId))
    .all();
  const files = db
    .select({ id: attachments.id, transactionId: attachments.transactionId })
    .from(attachments)
    .where(inIds(attachments.transactionId, all))
    .orderBy(asc(attachments.id))
    .all();
  const entriesOf = entriesNaming(db, ids);
  const refundsOf = refundsNaming(db, ids);
  const tagsOf = Map.groupBy(tags, ({ transactionId }) => transactionId);
  const filesOf = Map.groupBy(files, ({ transactionId }) => transactionId);
  const groups = Map.groupBy(rows, (row) => row.parentId ?? row.id);
  return new Map(
    [...groups].map(([id, own]) => {
      const parts = own.map(({ updatedAt, reviewed, recurringOccurrenceId, ...row }) => [
        {
          ...row,
          ...(asRestored && { deletedAt: null }),
          manualFields: row.manualFields.filter((field) => field !== 'reviewed'),
        },
        tagsOf.get(row.id)?.map(({ tagId }) => tagId),
        filesOf.get(row.id)?.map((file) => file.id),
        links.get(row.id),
        // Only when there are any: what is stored for rows without them stays right.
        ...(entriesOf.get(row.id)?.map((entry) => entry.id) ?? []),
        ...(refundsOf.get(row.id) ?? []),
      ]);
      return [id, createHash('sha256').update(JSON.stringify(parts)).digest('hex')];
    }),
  );
}
