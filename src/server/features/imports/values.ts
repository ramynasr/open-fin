import { type DateOrder, dateOrders } from '../../../shared/imports.ts';
import type { Currency } from '../../../shared/money.ts';
import { foldText } from '../../../shared/names.ts';

/* Reads the dates and amounts that banks write. Null is text that is not clearly one. */

/** The beginnings of month names, in English and French without accents. */
const monthNames = [
  /^jan/,
  /^fe/,
  /^mar/,
  /^a[pv]r/,
  /^ma[iy]/,
  /^jui?n/,
  /^jui?l/,
  /^a[ou]/,
  /^sep/,
  /^oct/,
  /^nov/,
  /^dec/,
];
const pad = (value: number) => String(value).padStart(2, '0');

function toIso(year: number, month: number, day: number): string | null {
  const full = year < 100 ? year + (year < 70 ? 2000 : 1900) : year;
  if (full < 1970 || full > 2100 || month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(Date.UTC(full, month, 0)).getUTCDate()) return null;
  return `${full}-${pad(month)}-${pad(day)}`;
}

export function parseDate(input: string, order: DateOrder): string | null {
  if (input.length > 40) return null;
  const text = input.trim().replace(/[T\s,]+\d{1,2}:\d{2}.*$/i, '');
  if (/^\d{8}$/.test(text) && order === 'YMD') {
    return toIso(Number(text.slice(0, 4)), Number(text.slice(4, 6)), Number(text.slice(6)));
  }

  const [, first, second, third] = /^(\d{1,4})[-/. ](\d{1,2})[-/. ](\d{1,4})$/.exec(text) ?? [];
  if (first && second && third) {
    if (order === 'YMD') {
      return first.length % 2 === 0 && third.length <= 2 ? toIso(+first, +second, +third) : null;
    }
    if (first.length > 2 || third.length % 2 === 1) return null;
    return order === 'DMY' ? toIso(+third, +second, +first) : toIso(+third, +first, +second);
  }

  const words = foldText(text)
    .split(/[\s,./-]+/)
    .filter(Boolean);
  const name = words.find((word) => /^[a-z]{3,}$/.test(word));
  const [one, other] = words.filter((word) => /^\d+$/.test(word));
  if (words.length !== 3 || !name || !one || !other) return null;
  const month = monthNames.findIndex((pattern) => pattern.test(name)) + 1;
  return one.length === 4 ? toIso(+one, month, +other) : toIso(+other, month, +one);
}

const currencyMark = /(?:CAD|CA|C|USD|US)?\s?\$|CAD|USD/gi;

/** The currencies that an amount names, as "US$5" and "5 USD" do. A plain "$" can be any. */
export const currenciesIn = (text: string): Set<Currency> =>
  new Set(
    [...text.matchAll(currencyMark)].flatMap(([mark]) =>
      /^u/i.test(mark) ? 'USD' : /^c/i.test(mark) ? 'CAD' : [],
    ),
  );

/** Reads an amount in cents. Brackets, a minus on either side and "DR" are money out. */
export function parseAmount(input: string, decimal: '.' | ','): number | null {
  if (input.length > 40) return null;
  const plain = input
    .replaceAll(/[\u2212\u2013]/g, '-')
    .replaceAll(currencyMark, '')
    .replaceAll(/[\s']/g, '');
  const inner = /^\((.*)\)$/.exec(plain)?.[1];
  const [, before, digits, after, side = ''] =
    /^([+-]?)([\d.,]+)([+-]?)(CR|DR)?$/i.exec(inner ?? plain) ?? [];
  if (!digits || !/\d/.test(digits)) return null;
  const [whole = '', cents = '', ...rest] = digits.split(decimal);
  const isWhole = /^(?:\d*|\d{1,3}(?:[.,]\d{3})+)$/.test(whole);
  const kept = cents.replace(/^(\d\d)0+$/, '$1');
  if (rest.length > 0 || !isWhole || !/^\d{0,2}$/.test(kept)) return null;
  const minor = Number(whole.replaceAll(/[.,]/g, '') + kept.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) return null;
  const isOut = inner !== undefined || before === '-' || after === '-' || /^dr$/i.test(side);
  return isOut && minor !== 0 ? -minor : minor;
}

export const readsAsNumber = (text: string) =>
  parseAmount(text, '.') !== null || parseAmount(text, ',') !== null;
/** Whether it is a number other than zero. */
export const isAmount = (text: string) => /[1-9]/.test(text) && readsAsNumber(text);
/** The same with cents or a sign, which numbers of other things do not have. */
export const isMoneyText = (text: string) =>
  /[.,]\d{2}\D*$|^\W*[-(]|-$/.test(text) && isAmount(text);

/**
 * Reads an amount of OFX in cents. The format has no marks between thousands, so a comma or a point
 * is always the decimal mark: "-20,000" is twenty. Null when it is no amount, or not one in cents.
 */
export function parseOfxAmount(input: string): number | null {
  const [, sign, whole = '', cents = ''] = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(input.trim()) ?? [];
  const kept = cents.replace(/0+$/, '');
  if (whole + cents === '' || kept.length > 2) return null;
  const minor = Number(whole + kept.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) return null;
  return sign === '-' && minor !== 0 ? -minor : minor;
}

/**
 * The same for the balance of a statement, which nobody is asked about. Some banks do mark its
 * thousands. With several marks it is clear which ones those are: "1,234.56". A single one is the
 * decimal mark here too.
 */
export function parseOfxBalance(input: string): number | null {
  const marks = input.replaceAll(/[^.,]/g, '');
  const last = marks.at(-1) === ',' ? ',' : '.';
  // One that comes back is between thousands.
  const isDecimal = marks.indexOf(last) === marks.length - 1;
  return parseAmount(input, (last === ',') === isDecimal ? ',' : '.');
}

/**
 * The mark that most amounts can be read with. `sure` is false when both read as many, and some of
 * them differently: "1.000" can be one or a thousand.
 */
export function detectDecimal(values: string[]): { decimal: '.' | ','; sure: boolean } {
  let [point, comma] = [0, 0];
  let differs = false;
  for (const value of values) {
    const [a, b] = [parseAmount(value, '.'), parseAmount(value, ',')];
    if (a !== null) point++;
    if (b !== null) comma++;
    if (a !== null && b !== null && a !== b) differs = true;
  }
  return { decimal: comma > point ? ',' : '.', sure: point !== comma || !differs };
}

/** Whether a date can be read as different days. */
export const isAmbiguousDate = (value: string) =>
  new Set(dateOrders.flatMap((order) => parseDate(value, order) ?? [])).size > 1;

/**
 * The order of day, month and year in a column, or null when less than half of it is dates. `sure` is false
 * when another order fits just as well, or reads a date that this one does not. The guess is then
 * the one with the fewest days still to come, and after that the one with the shorter steps from row
 * to row.
 */
export function detectDateOrder(
  values: string[],
  today: string,
): { order: DateOrder; sure: boolean } | null {
  const readings = dateOrders.map((order) => ({
    order,
    dates: values.map((value) => parseDate(value, order)),
  }));
  const fits = readings.flatMap(({ order, dates }) => {
    const read = dates.filter((date) => date !== null);
    if (read.length === 0 || read.length < values.length * 0.5) return [];
    const times = read.map((date) => Date.parse(date));
    const steps = times.reduce((sum, time, i) => sum + Math.abs(time - (times[i - 1] ?? time)), 0);
    const toCome = read.filter((date) => date > today).length;
    return [{ order, dates, count: read.length, toCome, steps }];
  });
  // An order that reads more of the column than the others is not a guess.
  const most = Math.max(...fits.map(({ count }) => count));
  const [best, ...others] = fits
    .filter(({ count }) => count === most)
    .sort((a, b) => a.toCome - b.toCome || a.steps - b.steps);
  if (!best) return null;
  const isSame = others.every(({ dates }) => dates.every((date, i) => date === best.dates[i]));
  const isAlone = readings.every(({ dates }) =>
    dates.every((date, i) => date === null || best.dates[i] !== null),
  );
  return { order: best.order, sure: isSame && isAlone };
}
