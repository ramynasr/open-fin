import type { QueryClient } from '@tanstack/react-query';
import { daysInRange } from '@/shared/dates';
import type { AccountRef } from '@/shared/reference';
import { suggestedWithin, type TransferInput, type TransferSide } from '@/shared/transfers';
import { candidatesQuery, type OwnSide } from './api';

/** The other side of a transfer in a form. */
export interface TransferValues {
  /** Null for money that comes from or goes to somewhere the app does not know. */
  accountId: string | null;
  /** Of the other side, when that is in another currency. Without a direction: that is implied. */
  amount: number | null;
  /** The line that is there already, or null to add one. Left out until the owner chooses. */
  lineId?: string | null;
}

export const noTransfer: TransferValues = { accountId: null, amount: null };

const gapBetween = (a: string, b: string) =>
  daysInRange(a < b ? { from: a, to: b } : { from: b, to: a }) - 1;

/**
 * The line that will be linked, or null to add one. Until the owner chooses, it is the same amount a
 * few days away at most, so that a payment both banks reported is not entered twice.
 */
export function chosenLine(
  { lineId }: TransferValues,
  candidates: TransferSide[],
  own: OwnSide,
): string | null {
  if (lineId === null) return null;
  const chosen = candidates.find(({ id }) => id === lineId);
  if (chosen) return chosen.id;
  const [nearest] = candidates;
  const isLikely =
    nearest &&
    own.date &&
    nearest.amount === -(own.amount ?? 0) &&
    gapBetween(nearest.date, own.date) <= suggestedWithin;
  return isLikely ? nearest.id : null;
}

/** What to send for a transfer, or what is still missing. Null when there is no other side. */
export async function readTransfer(
  client: QueryClient,
  own: OwnSide,
  value: TransferValues,
  accounts: AccountRef[],
): Promise<TransferInput | 'needs_amount' | null> {
  const { accountId, amount } = value;
  if (!accountId) return null;
  // Asked again, because what the form shows may be of a moment before the last change.
  const candidates = own.amount ? await client.fetchQuery(candidatesQuery(own, accountId)) : [];
  const lineId = chosenLine(value, candidates, own);
  if (lineId) return { lineId };
  const currencyOf = (id: string | null) => accounts.find((one) => one.id === id)?.currency;
  if (currencyOf(accountId) === currencyOf(own.accountId)) return { accountId };
  if (!amount) return 'needs_amount';
  return { accountId, amount: (own.amount ?? 0) > 0 ? -amount : amount };
}
