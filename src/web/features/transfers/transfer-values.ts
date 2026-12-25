import type { QueryClient } from '@tanstack/react-query';
import { daysInRange } from '@/shared/dates';
import type { AccountRef, CategoryRef } from '@/shared/reference';
import { suggestedWithin, type TransferCandidate, type TransferInput } from '@/shared/transfers';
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
 * few days away at most, so that a payment both banks reported is not entered twice. One that the owner
 * unlinked from this line, or turned down, has to be chosen.
 */
export function chosenLine(
  { lineId }: TransferValues,
  candidates: TransferCandidate[],
  own: OwnSide,
): string | null {
  if (lineId === null) return null;
  const chosen = candidates.find(({ id }) => id === lineId);
  if (chosen) return chosen.id;
  const nearest = candidates.find(({ isRejected }) => !isRejected);
  const isLikely =
    nearest &&
    own.date &&
    nearest.amount === -(own.amount ?? 0) &&
    gapBetween(nearest.date, own.date) <= suggestedWithin;
  return isLikely ? nearest.id : null;
}

/** The line that the form says it will link, as far as the server has answered. */
export const shownLine = (client: QueryClient, own: OwnSide, value: TransferValues) =>
  chosenLine(value, client.getQueryData(candidatesQuery(own, value.accountId).queryKey) ?? [], own);

/** What stops a transfer from being saved. */
export type TransferProblem = 'needs_amount' | 'check_line';

/**
 * What to send for a transfer, or what the owner has to do first. Null when there is no other side.
 * `shown` is the line that the form said it would link when they saved it: it may not have known yet
 * what is in the other account, and another line than that is never linked without asking.
 */
export async function readTransfer(
  client: QueryClient,
  own: OwnSide,
  value: TransferValues,
  { accounts, shown }: { accounts: AccountRef[]; shown: string | null },
): Promise<TransferInput | TransferProblem | null> {
  const { accountId, amount } = value;
  if (!accountId) return null;
  // Asked again, because what the form shows may be of a moment before the last change.
  const candidates = own.amount ? await client.fetchQuery(candidatesQuery(own, accountId)) : [];
  const lineId = chosenLine(value, candidates, own);
  if (lineId !== shown) return 'check_line';
  if (lineId) return { lineId };
  const currencyOf = (id: string | null) => accounts.find((one) => one.id === id)?.currency;
  if (currencyOf(accountId) === currencyOf(own.accountId)) return { accountId };
  if (!amount) return 'needs_amount';
  return { accountId, amount: (own.amount ?? 0) > 0 ? -amount : amount };
}

/** The two categories the app has for transfers. */
export type TransferKind = 'transfer' | 'card_payment';

/** Goes from one of those two to the other. A category that the owner made stays. */
export function fittingCategory(
  categories: CategoryRef[],
  categoryId: string | null,
  kind: TransferKind,
): string | null {
  const key = categories.find(({ id }) => id === categoryId)?.systemKey;
  if (key !== 'transfer' && key !== 'card_payment') return categoryId;
  return categories.find(({ systemKey }) => systemKey === kind)?.id ?? categoryId;
}
