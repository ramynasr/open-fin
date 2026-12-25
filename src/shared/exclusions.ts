import { type ExclusionField, exclusionFields } from './lists.ts';

type Exclusions = Record<ExclusionField, boolean>;

/**
 * What a new category does to the exclusions of a line: one that becomes a transfer gets both, less
 * those that are locked, and one that stops being a transfer loses those that came from it.
 * `derived` names the exclusions that are the category's from then on.
 */
export function exclusionsFrom(
  line: Exclusions & { derivedExclusions: ExclusionField[] },
  { wasTransfer, isTransfer }: { wasTransfer: boolean; isTransfer: boolean },
  isLocked: (field: ExclusionField) => boolean,
): { values: Partial<Exclusions>; derived: ExclusionField[] } {
  const all = (fields: ExclusionField[], value: boolean) =>
    Object.fromEntries(fields.map((field) => [field, value]));
  if (wasTransfer === isTransfer) return { values: {}, derived: line.derivedExclusions };
  if (!isTransfer) return { values: all(line.derivedExclusions, false), derived: [] };
  const derived = exclusionFields.filter((field) => !line[field] && !isLocked(field));
  return { values: all(derived, true), derived };
}
