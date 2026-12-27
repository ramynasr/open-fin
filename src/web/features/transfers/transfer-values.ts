import type { QueryClient } from '@tanstack/react-query';
import { daysInRange } from '@/shared/dates';
import type { AccountRef, CategoryRef } from '@/shared/reference';
import { suggestedWithin, type TransferCandidate, type TransferInput } from '@/shared/transfers';
import type { Records } from '@/web/lib/data-version';
import { candidatesQuery, type OwnSide, readCandidates } from './api';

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

/** One side of a transfer in a form: the line itself, and what the owner chose for the other side. */
export interface FormSide {
  own: OwnSide;
  value: TransferValues;
}

/**
 * The line that each side will be linked to, or null where one is added. `candidatesOf` gives what is
 * in the other account. Until the owner chooses, it is the same amount in the same currency, a few days
 * away at most, so that a payment both banks reported is not entered twice. One that the owner unlinked
 * from this line, or turned down, has to be chosen. Two parts of a split never get the same line: what
 * was chosen goes first, and then the order of the parts counts.
 */
export function chosenLines(
  sides: FormSide[],
  candidatesOf: (side: FormSide) => TransferCandidate[] | undefined,
  accounts: AccountRef[],
): (string | null)[] {
  const currencyOf = (id: string | null) => accounts.find((one) => one.id === id)?.currency;
  const taken = new Set<string>();
  const take = (line: TransferCandidate | undefined) => {
    if (line) taken.add(line.id);
    return line?.id ?? null;
  };
  const chosen = sides.map((side) =>
    take(candidatesOf(side)?.find(({ id }) => id === side.value.lineId && !taken.has(id))),
  );
  return sides.map((side, index) => {
    const { own, value } = side;
    if (chosen[index] || value.lineId === null) return chosen[index] ?? null;
    if (currencyOf(own.accountId) !== currencyOf(value.accountId)) return null;
    const nearest = candidatesOf(side)?.find(({ id, isRejected }) => !isRejected && !taken.has(id));
    const isLikely =
      nearest &&
      own.date &&
      nearest.amount === -(own.amount ?? 0) &&
      gapBetween(nearest.date, own.date) <= suggestedWithin;
    return take(isLikely ? nearest : undefined);
  });
}

/** The lines that the form says it will link, as far as the server has answered. */
export const shownLines = (client: QueryClient, sides: FormSide[], accounts: AccountRef[]) =>
  chosenLines(
    sides,
    ({ own, value }) => client.getQueryData(candidatesQuery(own, value.accountId).queryKey),
    accounts,
  );

/** What stops a transfer from being saved. */
export type TransferProblem = 'needs_amount' | 'check_line';

/**
 * What to send for each side, or what the owner has to do first. Null when there is no other side.
 * `shown` are the lines that the form said it would link when they saved it: it may not have known yet
 * what is in the other account, and another line than that is never linked without asking.
 */
export async function readTransfers(
  client: QueryClient,
  sides: FormSide[],
  {
    accounts,
    shown,
    records,
  }: { accounts: AccountRef[]; shown: (string | null)[]; records: Records },
): Promise<(TransferInput | TransferProblem | null)[]> {
  await Promise.all(
    sides.map(({ own, value }) => readCandidates(client, own, value.accountId, records)),
  );
  const lines = shownLines(client, sides, accounts);
  const currencyOf = (id: string | null) => accounts.find((one) => one.id === id)?.currency;
  return sides.map(({ own, value: { accountId, amount } }, index) => {
    if (!accountId) return null;
    const lineId = lines[index] ?? null;
    if (lineId !== shown[index]) return 'check_line';
    if (lineId) return { lineId };
    if (currencyOf(accountId) === currencyOf(own.accountId)) return { accountId };
    if (!amount) return 'needs_amount';
    return { accountId, amount: (own.amount ?? 0) > 0 ? -amount : amount };
  });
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
