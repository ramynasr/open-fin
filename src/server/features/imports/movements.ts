import type { Db } from '../../../db/client.ts';
import { transactions } from '../../../db/schema/index.ts';
import { inIds } from '../../lib/in-ids.ts';
import type { Movement } from '../../lib/ledger.ts';
import type { TransactionChanges } from '../../lib/transactions.ts';
import type { Stored } from './dedupe.ts';
import { type DraftRow, isRestored, type ReviewedRow } from './pipeline.ts';

type Row = typeof transactions.$inferSelect;

/**
 * What an existing transaction gets from the bank. What the owner entered stays; only what is
 * missing is filled in. The date moves when the bank had it earlier, because nothing can happen
 * after it posted, and the balance of the bank would not hold it otherwise.
 */
export function changesOf(
  { draft, date, amount, clearedAt, pending }: DraftRow,
  before: Row,
  existing: Stored,
  details: Partial<Pick<Row, 'payeeId' | 'notes' | 'checkNumber'>>,
): TransactionChanges {
  const wanted: TransactionChanges = {};
  if (!draft || !date || amount === null) return wanted;
  for (const [name, value] of Object.entries(details)) {
    const field = name as keyof typeof details;
    if (before[field] === null && value) wanted[field] = value;
  }
  if (!before.originalDescription || before.status === 'pending') {
    wanted.originalDescription = draft.originalDescription ?? before.originalDescription;
  }
  if (!pending) {
    if (date < before.date && !existing.isLinked) wanted.date = date;
    if (before.status === 'pending') Object.assign(wanted, { status: 'cleared', clearedAt });
    // Entered as cleared, but the bank's balance only has it from this day on.
    else if (!before.clearedAt && clearedAt && clearedAt > before.date)
      wanted.clearedAt = clearedAt;
  }
  // Otherwise the row that posts, often with another id, would not find it.
  else if (existing.byHand && before.status === 'cleared') wanted.status = 'pending';
  if (before.status === 'pending' && before.amount !== amount) wanted.amount = amount;
  return wanted;
}

/** The bank's balance only has it from this day on. Null when that is its own day. */
export const clearedLater = ({ draft, clearedAt }: DraftRow): string | null =>
  draft?.status === 'cleared' && clearedAt && clearedAt > draft.date ? clearedAt : null;

/** What saving these rows does to the balance of each account. */
export function movementsOf(db: Db, rows: ReviewedRow[]): Map<string, Movement[]> {
  const taken = rows.filter(({ action }) => action !== 'skip');
  const ids = taken.flatMap(({ verdict }) => verdict?.existing?.id ?? []);
  const isOne = inIds(transactions.id, ids);
  const stored = new Map(
    db
      .select()
      .from(transactions)
      .where(isOne)
      .all()
      .map((row) => [row.id, row]),
  );
  const moved = taken.flatMap(({ row, action, proposal, verdict }) => {
    const before = stored.get(verdict?.existing?.id ?? '');
    const of = (accountId: string, ...own: Movement[]) => own.map((one) => ({ accountId, one }));
    if (action === 'match') {
      if (!before || !verdict?.existing) return [];
      const after = { ...before, ...changesOf(row, before, verdict.existing, {}) };
      // It counts as it was already, so that is taken off.
      return of(before.accountId, { ...before, amount: -before.amount }, after);
    }
    if (before && isRestored(proposal, verdict)) return of(before.accountId, before);
    const { draft } = row;
    if (!draft) return [];
    const { date, amount, status } = draft;
    return of(row.accountId, { date, amount, status, clearedAt: clearedLater(row) });
  });
  return new Map(
    [...Map.groupBy(moved, ({ accountId }) => accountId)].map(([id, own]) => [
      id,
      own.map(({ one }) => one),
    ]),
  );
}
