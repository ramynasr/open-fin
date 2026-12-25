import { z } from 'zod';
import type { AccountKind, AccountType } from './accounts.ts';
import { addDays, addMonths, type DateRange } from './dates.ts';
import { type Currency, currencies } from './money.ts';

export const netWorthRanges = ['1m', '3m', '6m', '1y', '5y', 'ytd', 'all'] as const;
export type NetWorthRange = (typeof netWorthRanges)[number];
export const defaultNetWorthRange = '1y' satisfies NetWorthRange;

export const netWorthQuery = z.strictObject({
  range: z.enum(netWorthRanges).default(defaultNetWorthRange),
});

/** Cash is held; cards, lines of credit and loans are owed, also while one of them is paid ahead. */
export type NetWorthSide = 'asset' | 'debt';
export const sideOf = (kind: AccountKind): NetWorthSide => (kind === 'cash' ? 'asset' : 'debt');

/** At the end of a day. Both are positive amounts: what is held, and what is owed. */
export interface NetWorthPoint {
  date: string;
  assets: number;
  debts: number;
}
export const netOf = ({ assets, debts }: Pick<NetWorthPoint, 'assets' | 'debts'>) => assets - debts;

export interface NetWorthAccount {
  id: string;
  name: string;
  type: AccountType;
  institution: string | null;
  side: NetWorthSide;
  hidden: boolean;
  /** Whether the owner counts it. */
  counted: boolean;
  /** The day of its first record, null without any up to today. */
  since: string | null;
  /** The day it was closed, from which on it no longer counts. */
  closedOn: string | null;
  /**
   * What it held, or what was owed on it, when the first and the last day of the range ended. Null
   * before its first record and once it is closed. It says so for accounts that do not count, too.
   */
  start: number | null;
  end: number | null;
}

export interface NetWorthSection {
  currency: Currency;
  /** The days covered. They begin with the records when the range asks for more. */
  range: DateRange;
  step: 'day' | 'week' | 'month';
  /** Oldest first, with the first and the last day of the range. Empty when no account counts. */
  points: NetWorthPoint[];
  accounts: NetWorthAccount[];
}

export interface NetWorth {
  /** The day the range asks for, whose end is what today is compared with. Null for all there is. */
  asked: string | null;
  /** One for each currency that has accounts, never added together. */
  currencies: NetWorthSection[];
}

/**
 * The day at whose end a range starts, so that the change since then is that of a whole month or
 * year: this year is compared with the end of 31 December.
 */
export function askedDay(range: NetWorthRange, on: string): string | null {
  switch (range) {
    case 'all':
      return null;
    case 'ytd':
      return addDays(`${on.slice(0, 4)}-01-01`, -1);
    case '1y':
      return addMonths(on, -12);
    case '5y':
      return addMonths(on, -60);
    default:
      return addMonths(on, -Number(range.slice(0, 1)));
  }
}

/**
 * The days to draw: each one for up to 3 months, one a week for up to a year, and the last of each
 * month beyond. The first and the last day of the range are always among them.
 */
export function sampleDays({ from, to }: DateRange): Pick<NetWorthSection, 'step'> & {
  days: string[];
} {
  const step = from >= addMonths(to, -3) ? 'day' : from >= addMonths(to, -12) ? 'week' : 'month';
  // Backwards from the last day, so that weeks end on it.
  const before = (day: string) =>
    step === 'month'
      ? addDays(`${day.slice(0, 7)}-01`, -1)
      : addDays(day, step === 'week' ? -7 : -1);
  const days = [to];
  for (let day = before(to); day > from; day = before(day)) days.push(day);
  if (from < to) days.push(from);
  return { step, days: days.reverse() };
}

/** An account as it is stored, with `on` giving its balance at the end of a day. */
export interface HeldAccount extends Omit<NetWorthAccount, 'side' | 'start' | 'end'> {
  kind: AccountKind;
  currency: Currency;
  /** With the sign of the bank: below zero is owed. Null before the first record. */
  on: (day: string) => number | null;
}

/** Puts together what the accounts add up to, for the days from `range` until `today`. */
export function buildNetWorth(
  accounts: readonly HeldAccount[],
  range: NetWorthRange,
  today: string,
): NetWorth {
  const asked = askedDay(range, today);
  return {
    asked,
    currencies: currencies.flatMap((currency) => {
      const own = accounts.filter((account) => account.currency === currency);
      return own.length > 0 ? [buildSection(currency, own, asked, today)] : [];
    }),
  };
}

function buildSection(
  currency: Currency,
  accounts: HeldAccount[],
  asked: string | null,
  today: string,
): NetWorthSection {
  const counted = accounts.filter((account) => account.counted);
  // One that was opened and closed on the same day never counted.
  const begun = counted.flatMap(({ since, closedOn }) =>
    since && since <= today && (!closedOn || since < closedOn) ? [since] : [],
  );
  const [since = null] = begun.sort();
  const [from = today] = [asked, since]
    .filter((day) => day !== null)
    .sort()
    .reverse();
  const { step, days } = sampleDays({ from, to: today });
  const points = days.map((date): NetWorthPoint => {
    const sums = { asset: 0, debt: 0 };
    for (const account of counted) sums[sideOf(account.kind)] += sizeOn(account, date) ?? 0;
    return { date, assets: sums.asset, debts: sums.debt };
  });
  return {
    currency,
    range: { from, to: today },
    step,
    points: since ? points : [],
    accounts: accounts
      // Those of the days asked for and not of the days there are, which depend on what counts: an
      // account that is taken out must stay, to be put back.
      .filter(({ closedOn }) => !closedOn || !asked || closedOn > asked)
      .map((account) => {
        const { currency: _, kind, on: __, since, ...rest } = account;
        return {
          ...rest,
          side: sideOf(kind),
          since: since && since <= today ? since : null,
          start: sizeOn(account, from),
          end: sizeOn(account, today),
        };
      }),
  };
}

/**
 * What an account held or owed when a day ended, as a positive amount. This is where debts change
 * their sign: a card with -500 has 500 owed on it, and one that is paid ahead has less than nothing.
 * A closed account counts for the days it was open, whatever balance it was closed with.
 */
function sizeOn({ kind, closedOn, on }: HeldAccount, day: string): number | null {
  if (closedOn && day >= closedOn) return null;
  const balance = on(day);
  // Adding zero keeps an empty card from being "-0".
  return balance === null || sideOf(kind) === 'asset' ? balance : -balance + 0;
}
