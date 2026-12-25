import { asc } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, transactions } from '../../../db/schema/index.ts';
import { inIds } from '../../lib/in-ids.ts';
import { linkAdded } from '../transfers/link.ts';
import type { DraftRow } from './pipeline.ts';

type Row = typeof transactions.$inferSelect;

/**
 * Links the transfers in the app's own export again, when both sides were added just now. Anything less
 * certain stays for the page for transfers to suggest: one side that was here already, or two that do
 * not fit. `rows` are all of the file, and `added` has the transactions of those that were added. Returns
 * the ids of the transactions and parts that are linked.
 */
export function linkSides(db: Db, rows: DraftRow[], added: Map<DraftRow, Row>): Set<string> {
  const linesOf = ({ parts, transferId }: DraftRow) => parts ?? [{ transferId }];
  const named = rows.filter((row) => linesOf(row).some(({ transferId }) => transferId));
  const splitIds = named.flatMap((row) => (row.parts && added.get(row)?.id) || []);
  // Ids sort in the order they were given, which is that of the parts in the file.
  const parts = db
    .select()
    .from(transactions)
    .where(inIds(transactions.parentId, splitIds))
    .orderBy(asc(transactions.id))
    .all();
  const partsOf = Map.groupBy(parts, ({ parentId }) => parentId);
  const all = db.select().from(accounts).all();
  const currencyOf = new Map(all.map(({ id, currency }) => [id, currency]));

  const sides = named.flatMap((row) => {
    const whole = added.get(row);
    const saved = row.parts ? partsOf.get(whole?.id ?? '') : whole && [whole];
    return linesOf(row).flatMap(({ transferId }, place) =>
      transferId ? [{ transferId, line: saved?.[place] }] : [],
    );
  });
  const pairs: Parameters<typeof linkAdded>[1] = [];
  const linked = new Set<string>();
  for (const [a, b, ...others] of Map.groupBy(sides, (side) => side.transferId).values()) {
    if (!a?.line || !b?.line || others.length > 0) continue;
    const [out, into] = a.line.amount < 0 ? [a.line, b.line] : [b.line, a.line];
    const isPair =
      out.amount < 0 &&
      out.amount === -into.amount &&
      out.accountId !== into.accountId &&
      currencyOf.get(out.accountId) === currencyOf.get(into.accountId);
    if (!isPair) continue;
    pairs.push({ outLineId: out.id, inLineId: into.id });
    for (const { id } of [out, into]) linked.add(id);
  }
  linkAdded(db, pairs);
  return linked;
}
