import { fields } from './fields.ts';

/** Takes a search apart into terms and free words. It goes over the text once and never fails. */

export interface Problem {
  /** Where it is in the text, from `start` until before `end`. */
  start: number;
  end: number;
  message: string;
}

/** One value of a term, as in `category:groceries` or `payee:"Gentle Turnip Grocer"`. */
export interface Value {
  start: number;
  end: number;
  /** What comes before a quotation mark, which is all of it when there is none. */
  lead: string;
  quoted: string | null;
  /** The quotation marks are not right, which is a problem already. */
  isBroken: boolean;
}

export interface Term {
  start: number;
  end: number;
  /** In small letters. It can be one that does not exist. */
  field: string;
  isNegated: boolean;
  values: Value[];
}

export interface Word {
  start: number;
  end: number;
  text: string;
  isQuoted: boolean;
}

/** A field with something in front of it, as in `(category:food)` or `--amount>50`. */
const fieldInside = new RegExp(
  String.raw`(?<![\p{L}\p{N}_]|[\p{L}\p{N}_]-)(?:(?:${Object.keys(fields).join('|')}):|(?:amount|date)[<>=])`,
  'iu',
);

/** The fields with one value, in which a comma is part of it. They can do without the colon. */
const singleFields = ['amount', 'date'];

/** A phone puts in curly ones. */
const quoteMarks = '"“”„';
export const isQuoteMark = (char: string | undefined) => !!char && quoteMarks.includes(char);
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
const isLetter = (char: string | undefined) => char !== undefined && /\p{L}/u.test(char);
const isNameChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_-]/u.test(char);
const isOperator = (lead: string) => ['<', '>', '<=', '>=', '='].includes(lead);

/** The text in quotation marks. A mark inside it is written twice. */
export const quote = (text: string) =>
  `"${[...text].map((char) => (isQuoteMark(char) ? char + char : char)).join('')}"`;

export function scan(text: string): { terms: Term[]; words: Word[]; problems: Problem[] } {
  const terms: Term[] = [];
  const words: Word[] = [];
  const problems: Problem[] = [];
  let at = 0;
  const skipSpaces = () => {
    while (isSpace(text[at])) at += 1;
  };

  /** Starts at the first quotation mark and stops after the last, or after what sticks to it. */
  function readQuoted(isEnd: (char: string | undefined) => boolean): string {
    const start = at;
    let content = '';
    for (at += 1; at < text.length; at += 1) {
      const char = text[at] as string;
      if (isQuoteMark(char)) {
        if (text[at + 1] !== char) break;
        at += 1;
      }
      content += char;
    }
    if (at >= text.length) {
      problems.push({ start, end: at, message: 'The closing quotation mark is missing.' });
      return content;
    }
    at += 1;
    const after = at;
    while (at < text.length && !isEnd(text[at])) at += 1;
    if (at > after) {
      const message = 'Put a space after the closing quotation mark.';
      problems.push({ start: after, end: at, message });
    }
    return content;
  }

  function readValues(isList: boolean): Value[] {
    const values: Value[] = [];
    const isEnd = (char: string | undefined) => isSpace(char) || (isList && char === ',');
    for (;;) {
      const start = at;
      const before = problems.length;
      let lead = '';
      let quoted: string | null = null;
      while (at < text.length && quoted === null) {
        if (!isList && isOperator(lead)) skipSpaces();
        const char = text[at];
        if (char === undefined || isEnd(char)) break;
        if (isQuoteMark(char)) quoted = readQuoted(isEnd);
        else {
          lead += char;
          at += 1;
        }
      }
      values.push({ start, end: at, lead, quoted, isBroken: problems.length > before });
      if (!isList || text[at] !== ',') return values;
      at += 1;
      skipSpaces();
    }
  }

  /** The amount or date just before, to notice a range with spaces in it. */
  let single: Term | null = null;
  for (skipSpaces(); at < text.length; skipSpaces()) {
    const start = at;
    const before = single;
    single = null;
    const isNegated = text[at] === '-' && (isLetter(text[at + 1]) || isQuoteMark(text[at + 1]));
    if (isNegated) at += 1;
    const nameStart = at;
    if (isLetter(text[at])) while (isNameChar(text[at])) at += 1;
    const field = text.slice(nameStart, at).toLowerCase();
    const isSingle = singleFields.includes(field);
    if (field && (text[at] === ':' || (isSingle && isOperator(text[at] ?? '')))) {
      if (text[at] === ':') at += 1;
      const values = readValues(!isSingle);
      const term = { start, end: at, field, isNegated, values };
      terms.push(term);
      if (isSingle) single = term;
      continue;
    }
    const isQuoted = at === nameStart && isQuoteMark(text[at]);
    let content = '';
    if (isQuoted) content = readQuoted(isSpace);
    else {
      while (at < text.length && !isSpace(text[at])) at += 1;
      content = text.slice(start, at);
    }
    if (isNegated) {
      const message =
        'Words cannot be left out, only what a field finds. To search for the dash, put it in quotation marks.';
      problems.push({ start, end: at, message });
      continue;
    }
    words.push({ start, end: at, text: content, isQuoted });
    if (isQuoted) continue;
    const isOpen = before?.values.at(-1)?.lead.endsWith('..');
    if (before && (content.startsWith('..') || (isOpen && /^[$\d]/.test(content)))) {
      const message = 'Write a range without spaces, such as 50..100 or 2026-01..2026-03.';
      problems.push({ start: before.start, end: at, message });
    } else if (fieldInside.test(content)) {
      const message =
        'Put a space before a field, and nothing else but one minus sign. To search for this text, put it in quotation marks.';
      problems.push({ start, end: at, message });
    }
  }
  return { terms, words, problems };
}
