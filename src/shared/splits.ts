import { allocate } from './money.ts';

/** The amounts of the parts of a split while it is being made. Null is one not filled in yet. */
type PartAmounts = readonly (number | null)[];

/** What the parts leave of the amount. Its sign says whether it is money out or in. */
export const restOf = (amount: number, parts: PartAmounts): number =>
  parts.reduce<number>((rest, part) => rest - (part ?? 0), amount);

/**
 * Shares the rest among the parts without an amount, to the cent. With fewer cents than such parts,
 * the last of them stay empty, because a part of nothing is only there when the owner typed it.
 */
export function shareRest(amount: number, parts: PartAmounts): (number | null)[] {
  const rest = restOf(amount, parts);
  const empty = parts.flatMap((part, index) => (part === null ? [index] : []));
  const receivers = empty.slice(0, Math.abs(rest));
  if (receivers.length === 0) return [...parts];
  const shares = allocate(rest, Array(receivers.length).fill(1));
  return parts.map((part, index) => part ?? shares[receivers.indexOf(index)] ?? null);
}

/** The amount of one part with the rest on top. Null when that changes nothing or leaves nothing. */
export function withRest(amount: number, parts: PartAmounts, index: number): number | null {
  const rest = restOf(amount, parts);
  return rest === 0 ? null : (parts[index] ?? 0) + rest || null;
}
