import { foldText } from './names.ts';

/* The payee in a bank text such as "E-TRANSFER SENT ROBIN PUFFIN K7P2QX", after its beginning. */

const longestName = 200;
const isLetterOrDigit = /^[\p{L}\p{N}]/u;

/**
 * What a text goes on with after the longest of these beginnings, made into a name. The beginnings
 * come from `matchText`. Null when nothing is left that can be one, or when a word goes on.
 */
export function payeeAfter(text: string, starts: string[]): string | null {
  for (const start of starts.toSorted((a, b) => b.length - a.length)) {
    const rest = restAfter(text, start);
    if (rest !== null) return toName(rest);
  }
  return null;
}

/** Compares as `matchText` does, letter by letter, so that the rest keeps its accents and capitals. */
function restAfter(text: string, start: string): string | null {
  let folded = '';
  let at = 0;
  for (const char of text) {
    if (folded.length >= start.length) break;
    at += char.length;
    if (!/\s/.test(char)) folded += foldText(char);
    else if (folded !== '' && !folded.endsWith(' ')) folded += ' ';
  }
  if (start === '' || folded !== start) return null;
  // An accent can be a character of its own.
  const rest = text.slice(at).replace(/^\p{M}+/u, '');
  return isLetterOrDigit.test(start.slice(-1)) && isLetterOrDigit.test(rest) ? null : rest;
}

const digitsIn = (word: string) => word.replaceAll(/\D/g, '').length;
const hasLetter = (word: string) => /\p{L}/u.test(word);
/** Marks alone, or something the bank has made unreadable, as in "***x0x". */
const isNoWord = (word: string) => !/[\p{L}\p{N}]/u.test(word) || word.includes('**');

/** A number, or letters and digits that no name has: "K7P2QX" and "AB-1234", but not "3M". */
function isReference(word: string): boolean {
  const digits = digitsIn(word);
  if (digits === 0) return false;
  if (!hasLetter(word)) return true;
  const { length } = word.replaceAll(/[^\p{L}\p{N}]/gu, '');
  return length >= 5 && (digits > 1 || length === word.length);
}

/** Of a card or an account, also in groups. */
const longNumber = /\d(?:[ -]?\d){12}/;

function toName(rest: string): string | null {
  const words = rest.split(/\s+/);
  // The number of the card or the payment, where the bank puts it first.
  const isInFront = (word: string) => isNoWord(word) || (!hasLetter(word) && digitsIn(word) >= 4);
  const from = words.findIndex((word) => !isInFront(word));
  const to = words.findLastIndex((word) => !isNoWord(word) && !isReference(word));
  if (from < 0 || to < from) return null;
  const name = words
    .slice(from, to + 1)
    .join(' ')
    .normalize('NFC')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[\s#*:;,/–—-]+$/u, '')
    .slice(0, longestName)
    .trim()
    .toWellFormed();
  if (!hasLetter(name) || !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(name)) return null;
  if (longNumber.test(name) || name.includes('**')) return null;
  return /\p{Ll}/u.test(name) ? name : inTitleCase(name);
}

/** As an import writes a name that came in capitals: "L'ÉPICERIE DU CHÊNE" is "L'Épicerie Du Chêne". */
const inTitleCase = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(
      /(?<![\p{L}\p{N}’'])\p{L}|(?<=\p{L}['’])\p{L}{2}/gu,
      (start) => start.charAt(0).toUpperCase() + start.slice(1),
    );
