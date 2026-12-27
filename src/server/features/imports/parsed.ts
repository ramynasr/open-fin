import type { transactionFlags } from '../../../shared/lists.ts';

/** What every kind of source is turned into. Files do it in csv.ts and ofx.ts, a sync does it itself. */
export interface ParsedRow {
  /** Names the row within its source, counted from 1. */
  line: number;
  /** The account number or id the source gives. Empty when it speaks of one account only. */
  accountKey: string;
  /** What the source calls the account, to show it. */
  accountName?: string | null;
  /** Null when the source does not say. */
  currency: string | null;
  /** Only a mark at its own amount or balance names the currency, which says nothing about other rows. */
  isMarked?: true;
  /** The day the bank posted it; for a pending row, the day it was made. Null if unreadable. */
  date: string | null;
  /** In minor units, negative for money out. Null if unreadable. */
  amount: number | null;
  /** All of the bank's text, as it is. */
  description: string | null;
  /** The part of the text that names the payee. */
  name: string | null;
  externalId: string | null;
  checkNumber: string | null;
  pending: boolean;
  category: string | null;
  tags: string[];
  notes: string | null;
  /**
   * The day it left or reached the account. Only needed when `date` is not the posted day: then
   * the date of the balance that came along.
   */
  clearedAt?: string;
  /** What only the app itself knows, in a row of its own export. */
  own?: OwnDetails;
}

/** Whether something counts there. It is `false` too when its whole account does not. */
export interface Counted {
  inPlan: boolean;
  inReports: boolean;
}

export interface OwnDetails extends Counted {
  reviewed: boolean;
  flag: (typeof transactionFlags)[number] | null;
  /** The same on both sides of a transfer. That of a split is in its parts. */
  transferId: string | null;
  /** Whether the file has only some of the parts of a split, or one alone. */
  isPartial: boolean;
  /** Of a split, whose categories and tags are in them. Otherwise empty. */
  parts: (Counted &
    Pick<ParsedRow, 'category' | 'tags' | 'notes'> &
    Pick<OwnDetails, 'transferId'> & { amount: number })[];
}

/** What an account held at the end of a day, without what was pending. */
export interface ParsedBalance {
  accountKey: string;
  currency: string | null;
  date: string;
  balance: number;
  /** The bank calls it that, so it can leave out what is on hold or add a credit limit. */
  isAvailable?: true;
}

export interface ParsedSource {
  rows: ParsedRow[];
  balances: ParsedBalance[];
  /** The days an account was asked for, when the source says so. Otherwise those of its rows. */
  periods: { accountKey: string; currency: string | null; from: string; to: string }[];
  linesLeftOut: number;
  hasInvestments: boolean;
  balanceDisagrees: boolean;
}

/**
 * An amount that cannot be read leaves the currency open. It is then the one of the other rows. Marks at
 * amounts are about their own rows, so with those alone a row that can be read and has none stays open,
 * and the others with it.
 */
export function mainCurrencies(rows: ParsedRow[]): Map<string, string> {
  return new Map(
    [...Map.groupBy(rows, ({ accountKey }) => accountKey)].flatMap(([key, own]) => {
      const named = own.filter(({ currency }) => currency);
      const isOpen = own.some(({ currency, amount }) => !currency && amount !== null);
      const main = named.find(({ isMarked }) => !isMarked) ?? (isOpen ? undefined : named[0]);
      return main?.currency ? [[key, main.currency]] : [];
    }),
  );
}
