import type { TransactionRow } from '@/shared/transactions';

/** A row of the register: a transaction, or below a split that is open, one of its parts. */
export interface RegisterRow extends TransactionRow {
  /** What a part belongs to. */
  part?: { whole: TransactionRow; number: number; isCounted: boolean };
}

/** The parts of a split as rows, or undefined if it is not split. */
export function partRows(row: RegisterRow): RegisterRow[] | undefined {
  if (row.parts.length === 0) return undefined;
  return row.parts.map((part, index) => ({
    ...row,
    ...part,
    parts: [],
    matchedAmount: part.amount,
    matchedPartIds: null,
    part: {
      whole: row,
      number: index + 1,
      isCounted: row.matchedPartIds?.includes(part.id) ?? true,
    },
  }));
}
