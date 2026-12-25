import { type ExclusionField, exclusionFields } from '@/shared/lists';
import type { PartInput, TransactionPart } from '@/shared/transactions';
import type { Direction } from '@/web/components/money-input';
import { type FormSide, noTransfer, type TransferValues } from '../transfers/transfer-values';

type Exclusions = Record<ExclusionField, boolean>;

/** A part of a split in the form. */
export interface PartValues extends Exclusions {
  /** Null for a part that is not stored yet. */
  partId: string | null;
  /** Null until it is filled in. */
  amount: number | null;
  categoryId: string | null;
  tagIds: string[];
  notes: string;
  /** The exclusions the owner or a rule chose, not those that come with a transfer category. */
  own: Exclusions;
  /** The other side it gets, for a part that is not linked yet. */
  transfer: TransferValues;
}

/**
 * The amounts to change when the whole turns from money out into money in or back: those of the parts
 * that are filled in, if all of them went the way the whole did. Parts that go both ways were made
 * so on purpose.
 */
export function turnedAmounts(
  parts: Pick<PartValues, 'amount'>[],
  isFixed: (index: number) => boolean,
  now: Direction,
): { index: number; amount: number }[] {
  const filled = parts.flatMap(({ amount }, index) =>
    amount && !isFixed(index) ? [{ index, amount: -amount }] : [],
  );
  return filled.every(({ amount }) => amount > 0 === (now === 'in')) ? filled : [];
}

/** Text as the server stores it. */
export const stored = (text: string | null) => text?.trim() || null;

/** The exclusions the owner or a rule chose, without those that only came with the category. */
export function ownExclusions(line?: Exclusions & Pick<TransactionPart, 'derivedExclusions'>) {
  const isOwn = (field: ExclusionField) =>
    !!line?.[field] && !line.derivedExclusions.includes(field);
  return {
    excludeFromPlan: isOwn('excludeFromPlan'),
    excludeFromReports: isOwn('excludeFromReports'),
  };
}

export const emptyPart = (categoryId: string | null = null): PartValues => ({
  partId: null,
  amount: null,
  categoryId,
  tagIds: [],
  notes: '',
  excludeFromPlan: false,
  excludeFromReports: false,
  own: ownExclusions(),
  transfer: noTransfer,
});

export const partValuesOf = (part: TransactionPart): PartValues => ({
  partId: part.id,
  amount: part.amount,
  categoryId: part.categoryId,
  tagIds: part.tagIds,
  notes: part.notes ?? '',
  excludeFromPlan: part.excludeFromPlan,
  excludeFromReports: part.excludeFromReports,
  own: ownExclusions(part),
  transfer: noTransfer,
});

/** The parts as sides of transfers, in the same order. */
export const sidesOfParts = ({
  accountId,
  date,
  parts,
}: Pick<FormSide['own'], 'accountId' | 'date'> & { parts: PartValues[] }): FormSide[] =>
  parts.map(({ partId, amount, transfer }) => ({
    own: { lineId: partId, accountId, date, amount },
    value: transfer,
  }));

/**
 * What to send for the parts, or undefined when they are as they were. A part that is stored
 * already goes with its amount and what was changed; exclusions also when its category crossed the
 * line to or from a transfer, which would change them by itself. The other sides of transfers are
 * for `readTransfer`, in the same order.
 */
export function changedParts(
  before: TransactionPart[],
  parts: PartValues[],
  isTransfer: (categoryId: string | null) => boolean,
): PartInput[] | undefined {
  let isChanged = before.length !== parts.length;
  const sent = parts.map(({ partId, own: _, transfer, ...values }) => {
    if (transfer.accountId) isChanged = true;
    // A part without an amount is refused by the schema, which names the field.
    const part = { ...values, notes: stored(values.notes), amount: values.amount as number };
    const old = before.find(({ id }) => id === partId);
    if (!old) {
      isChanged = true;
      return part;
    }
    const crosses = isTransfer(old.categoryId) !== isTransfer(part.categoryId);
    const addTagIds = part.tagIds.filter((id) => !old.tagIds.includes(id));
    const removeTagIds = old.tagIds.filter((id) => !part.tagIds.includes(id));
    const changes: Partial<PartInput> = {
      ...(part.categoryId !== old.categoryId && { categoryId: part.categoryId }),
      ...(part.notes !== stored(old.notes) && { notes: part.notes }),
      // Not all of its tags, as it may have got others elsewhere.
      ...(addTagIds.length > 0 && { addTagIds }),
      ...(removeTagIds.length > 0 && { removeTagIds }),
    };
    for (const field of exclusionFields) {
      if (crosses || part[field] !== old[field]) changes[field] = part[field];
    }
    if (Object.keys(changes).length > 0 || part.amount !== old.amount) isChanged = true;
    return { id: old.id, amount: part.amount, ...changes };
  });
  return isChanged ? sent : undefined;
}
