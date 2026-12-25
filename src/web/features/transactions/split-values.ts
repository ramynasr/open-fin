import { type ExclusionField, exclusionFields } from '@/shared/lists';
import type { PartInput, TransactionPart } from '@/shared/transactions';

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
});

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * What to send for the parts, or undefined when they are as they were. A part that is stored
 * already goes with its amount and what was changed; exclusions also when its category crossed the
 * line to or from a transfer, which would change them by itself.
 */
export function changedParts(
  before: TransactionPart[],
  parts: PartValues[],
  isTransfer: (categoryId: string | null) => boolean,
): PartInput[] | undefined {
  let isChanged = before.length !== parts.length;
  const sent = parts.map(({ partId, own: _, ...values }) => {
    // A part without an amount is refused by the schema, which names the field.
    const part = { ...values, notes: stored(values.notes), amount: values.amount as number };
    const old = before.find(({ id }) => id === partId);
    if (!old) {
      isChanged = true;
      return part;
    }
    const crosses = isTransfer(old.categoryId) !== isTransfer(part.categoryId);
    const changes: Partial<PartInput> = {
      ...(part.categoryId !== old.categoryId && { categoryId: part.categoryId }),
      ...(part.notes !== stored(old.notes) && { notes: part.notes }),
      ...(!sameSet(part.tagIds, old.tagIds) && { tagIds: part.tagIds }),
    };
    for (const field of exclusionFields) {
      if (crosses || part[field] !== old[field]) changes[field] = part[field];
    }
    if (Object.keys(changes).length > 0 || part.amount !== old.amount) isChanged = true;
    return { id: old.id, amount: part.amount, ...changes };
  });
  return isChanged ? sent : undefined;
}
