import { z } from 'zod';

/** Amounts are integers in the currency's minor unit (cents). Negative is money out. */
export const currencies = ['CAD', 'USD'] as const;
export type Currency = (typeof currencies)[number];
export const currencySchema = z.enum(currencies);
/** Until the owner chooses another one in the preferences. */
export const defaultCurrency: Currency = 'CAD';

/** Sorts currencies by name, with the owner's default first. */
export const byCurrency =
  (first: Currency = defaultCurrency) =>
  (a: Currency, b: Currency): number =>
    Number(b === first) - Number(a === first) || a.localeCompare(b);

/**
 * The currencies in the order to show them: first those with something to show, and among equals the
 * owner's default, `first`, then by code. What is behind the first can be drawn large, and is never all
 * zeros while another has figures.
 */
export const leadingFirst = (
  has: (currency: Currency) => boolean,
  first: Currency = defaultCurrency,
): Currency[] => {
  const rank = (currency: Currency) => 2 * Number(has(currency)) + Number(currency === first);
  return currencies.toSorted((a, b) => rank(b) - rank(a) || a.localeCompare(b));
};

export const moneySchema = z.int();

/** Digits, or groups of three with the same mark between all of them: "1,234,567". */
const pointDecimal = /^(\d*|[1-9]\d{0,2}([, ])\d{3}(?:\2\d{3})*)(?:\.(\d{0,2}))?$/;
const commaDecimal = /^(\d+|[1-9]\d{0,2}([. ])\d{3}(?:\2\d{3})*),(\d{1,2})$/;
/** Sign, currency mark, sign, digits, currency mark: "-$5", "$-5", "CAD $5", "5 $", "$5 USD". */
const typedAmount =
  /^([+-]?)\s*(?:(?:CAD|USD)?\s*(?:US|CA|C)?\$|CAD|USD)?\s*([+-]?)\s*([\d.,\s]*\d[\d.,\s]*?)\s*(?:\$|CAD|USD)?$/i;

/**
 * Reads an amount a person typed, in English or French style, into minor units.
 * Null when it is not clearly an amount: "1.234" could be either, so it is refused. With a
 * `currency`, also null when the text names another one; a bare "$" fits both.
 */
export function parseMoney(input: string, currency?: Currency): number | null {
  const text = input.replaceAll('\u2212', '-').replaceAll(/\s/g, ' ').trim();
  const bracketed = /^\((.*)\)$/.exec(text)?.[1];
  const [, before = '', after = '', digits = ''] = typedAmount.exec(bracketed ?? text) ?? [];
  const sign = before + after;
  if (sign.length > (bracketed === undefined ? 1 : 0)) return null;

  const named = new Set(
    [...text.matchAll(/USD|US(?=\$)|CAD|CA?(?=\$)/gi)].map(([mark]) =>
      mark.toUpperCase().startsWith('U') ? 'USD' : 'CAD',
    ),
  );
  if (currency) named.add(currency);
  if (named.size > 1) return null;

  const match = pointDecimal.exec(digits) ?? commaDecimal.exec(digits);
  if (!match || digits === '') return null;

  const [, whole = '', , cents = ''] = match;
  const minor = Number(whole.replaceAll(/[., ]/g, '') + cents.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) return null;
  return (sign === '-' || bracketed !== undefined) && minor !== 0 ? -minor : minor;
}

export interface FormatMoneyOptions {
  /** Show cents. On by default. */
  cents?: boolean;
  sign?: 'auto' | 'always' | 'never';
  locale?: string;
}

/** The amount as plain decimal text, such as "-1234.50". Dividing by 100 would round very large ones. */
export function toDecimal(amount: number): string {
  const digits = String(Math.abs(amount)).padStart(3, '0');
  return `${amount < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** Zero never has a sign, not even an amount that only rounds to zero. */
const signDisplay = { auto: 'negative', always: 'exceptZero', never: 'never' } as const;

/** Making a formatter takes much longer than using it, and a report can show thousands of amounts. */
const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(
  currency: Currency | undefined,
  { cents = true, sign = 'auto', locale = 'en-CA' }: FormatMoneyOptions,
): Intl.NumberFormat {
  const key = [locale, currency, cents, sign].join();
  const known = formatters.get(key);
  if (known) return known;
  const formatter = new Intl.NumberFormat(locale, {
    ...(currency ? { style: 'currency', currency } : { minimumFractionDigits: 2 }),
    signDisplay: signDisplay[sign],
    ...(cents ? {} : { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  });
  formatters.set(key, formatter);
  return formatter;
}

export function formatMoney(
  amount: number,
  currency: Currency | undefined,
  options: FormatMoneyOptions = {},
): string {
  return formatterFor(currency, options).format(toDecimal(amount) as `${number}`);
}

/**
 * Shares an amount out by whole-number weights without losing a cent. The parts always add up to
 * the total; leftover cents go to the parts that lost most to rounding, first come first served.
 */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((acc, weight) => acc + BigInt(weight), 0n);
  if (sum === 0n || weights.some((weight) => weight < 0)) {
    throw new RangeError('Weights must be zero or more, with at least one above zero');
  }
  const amount = BigInt(Math.abs(total));
  const shares = weights.map((weight, index) => {
    const product = amount * BigInt(weight);
    return { index, part: product / sum, lost: product % sum };
  });
  const leftover = Number(amount - shares.reduce((acc, { part }) => acc + part, 0n));
  const byLoss = shares.toSorted((a, b) => Number(b.lost - a.lost) || a.index - b.index);
  for (const share of byLoss.slice(0, leftover)) share.part += 1n;
  return shares.map(({ part }) => Number(total < 0 ? -part : part));
}
