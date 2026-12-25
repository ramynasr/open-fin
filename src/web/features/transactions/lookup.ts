import { useMemo } from 'react';
import { type Currency, defaultCurrency } from '@/shared/money';
import type { Reference } from '@/shared/reference';
import type { Transaction } from '@/shared/transactions';
import { useReference } from '@/web/lib/reference';

const byId = <T extends { id: string }>(records: T[] = []) =>
  new Map(records.map((record) => [record.id, record]));

/** The records that transactions refer to, by id. Empty while they are loading. */
export function useLookup() {
  const { data } = useReference();
  return useMemo(() => toLookup(data), [data]);
}

export const toLookup = (reference?: Reference) => ({
  accounts: byId(reference?.accounts),
  categories: byId(reference?.categories),
  tags: byId(reference?.tags),
});
export type Lookup = ReturnType<typeof toLookup>;

export const currencyOf = ({ accountId }: Transaction, { accounts }: Lookup): Currency =>
  accounts.get(accountId)?.currency ?? defaultCurrency;

/** Its own tags and those of its parts. */
export const allTagIds = ({ tagIds, parts }: Transaction): string[] => [
  ...new Set([...tagIds, ...parts.flatMap((part) => part.tagIds)]),
];

/** Its own notes and those of its parts. */
export const allNotes = ({ notes, parts }: Transaction): string =>
  [notes, ...parts.map((part) => part.notes)].filter(Boolean).join('; ');
