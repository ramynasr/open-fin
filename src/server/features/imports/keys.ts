import { createHash } from 'node:crypto';
import { refuseFile } from './decode.ts';

const letters = 'ABCDEFGHIJKLMNOP';

/** Numbers of accounts are written with and without dashes, spaces and quotes. */
const plain = (key: string) => key.replaceAll(/[\s'"-]/g, '').toUpperCase();
const digitsOf = (key: string) => key.replaceAll(/\D/g, '');

/**
 * What is kept of the number of an account or a card, to know it again: the last four digits and
 * twelve bits of a hash, as in `4242#KDA`. A whole hash would give the number away, because there
 * are few enough card numbers to try them all. With twelve bits, thousands of bank accounts and
 * dozens of cards fit, and still two accounts of one owner that end in the same digits are told
 * apart in all but one case in 4096. A name, and what has no more than four digits, stays as it is.
 */
export function routeKey(key: string): string {
  const text = plain(key);
  const digits = digitsOf(text);
  if (digits.length <= 4) return text;
  const [first = 0, second = 0] = createHash('sha256').update(text).digest();
  const places = [first >> 4, first & 15, second >> 4];
  return `${digits.slice(-4)}#${places.map((place) => letters[place]).join('')}`;
}

/** The same to show it, with a name as the file writes it. */
export const shownKey = (key: string) => (digitsOf(key).length <= 4 ? key.trim() : routeKey(key));

/** Thirteen to nineteen digits, alone or in groups, are the number of a card or an account. */
const isWholeNumber = (text: string) =>
  /^\d[\d\s-]*$/.test(text) && digitsOf(text).length >= 13 && digitsOf(text).length <= 19;

/** What to show and keep of a cell that has another role. `isAccount` says what its column holds. */
export function hideNumber(text: string, isAccount: boolean): string {
  // Some banks put quotes around a number, so that a spreadsheet leaves it as it is.
  const bare = text.replaceAll(/^['"\s]+|['"\s]+$/g, '');
  const isNumber = isWholeNumber(bare) || (isAccount && /^[#*x\d][#*x\d\s-]*$/i.test(bare));
  return isNumber ? shownKey(bare) : text;
}

/**
 * The same for all rows of a file, of which most have the same number. Two numbers that would look
 * the same are refused, because the rows of both would go to one account.
 */
export function keyShower(): (key: string) => string {
  const keys = new Map<string, string>();
  const numbers = new Map<string, string>();
  return (key) => {
    const known = keys.get(key);
    if (known !== undefined) return known;
    const shown = shownKey(key);
    const number = plain(key);
    if ((numbers.get(routeKey(key)) ?? number) !== number) {
      refuseFile(
        `Two accounts in this file end in ${digitsOf(number).slice(-4)} and cannot be told apart. Download them one at a time, and check which account each file goes to.`,
      );
    }
    keys.set(key, shown);
    numbers.set(routeKey(key), number);
    return shown;
  };
}

/** Leaves the last four digits of these accounts in a text, such as the name of a file. */
export function hideNumbers(text: string, keys: string[]): string {
  // Every second part is digits. A number can be several of them, with dashes or spaces between.
  const parts = text.split(/(\d+)/);
  for (let start = 1; start < parts.length; start += 2) {
    for (let end = start; end < parts.length; end += 2) {
      if (end > start && !/^[\s-]+$/.test(parts[end - 1] ?? '')) break;
      const number = parts.slice(start, end + 1).join('');
      if (!keys.includes(routeKey(number))) continue;
      const rest = hideNumbers(parts.slice(end + 1).join(''), keys);
      return parts.slice(0, start).join('') + digitsOf(number).slice(-4) + rest;
    }
  }
  return text;
}

/**
 * Leaves the last four digits of every number that is long enough to be one of an account, for a
 * text from a file whose accounts are not known. Days stay.
 */
export const maskNumbers = (text: string) =>
  text.replaceAll(
    /(?<day>(?<!\d)(?:19|20)\d\d([-_. ]?)(?:0[1-9]|1[0-2])\2(?:0[1-9]|[12]\d|3[01])(?!\d))|\d(?:[\s._-]*\d){6,}/g,
    (found, day) => day ?? digitsOf(found).slice(-4),
  );
