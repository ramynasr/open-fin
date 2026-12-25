import { isDeepStrictEqual } from 'node:util';
import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type CsvMapping,
  csvMapping,
  type ImportMapping,
  type ImportQuestion,
  type ofxMapping,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import type { AccountKinds } from './answers.ts';
import type { Column } from './columns.ts';
import { exampleLines } from './examine.ts';
import type { ParsedRow } from './parsed.ts';

/*
 * What Open Fin knows about the files of some banks. A profile proposes how to read a file and
 * settles nothing, until it is verified. See "Built-in profiles" in docs/import-profiles.md.
 */

interface BuiltIn {
  id: string;
  /** The name the owner sees. */
  bank: string;
  /**
   * True once it was checked with a file that the bank itself made, and never because of
   * documentation, the settings of another program or what someone remembers. A verified profile
   * proves the signs, so a wrong one turns someone's money round without a question.
   */
  isVerified: boolean;
  /** The kinds of account that it speaks for. */
  kinds: readonly AccountKind[];
}

export interface CsvProfile extends BuiltIn {
  /** The names of the columns, in small letters and without accents and marks. */
  header: readonly RegExp[];
  /** What the cells of every row look like, to know a file without names. */
  row?: readonly RegExp[];
  reading: Partial<CsvMapping> & Pick<CsvMapping, 'date' | 'dateOrder' | 'amount'>;
}

export interface OfxProfile extends BuiltIn {
  /** Fits what the file calls the bank, or what the owner does, in the same small letters. */
  names: RegExp;
  flags: Omit<ReturnType<typeof ofxMapping.parse>, 'format'>;
}

const amountOrNothing = /^(?:[-+(]?\s?\$?\s?\d[\d\s.,]*\$?\)?-?)?$/;

/**
 * One file for all accounts, with a column for each currency. The English names come from three
 * sources that agree. The French ones are not certain, so only what they have in common is asked
 * for, each in its place.
 */
const rbcCsv: CsvProfile = {
  ...{ id: 'ca.rbc.csv', bank: 'RBC', isVerified: false, kinds: ['cash', 'credit'] },
  header: [
    /\btype\b/,
    /account|compte/,
    /\bdate\b/,
    /cheque|check/,
    /^description 1$/,
    /^description 2$/,
    /^cad?$/,
    /^usd?$/,
  ],
  row: [
    /^\p{L}[\p{L}\s]*$/u,
    /^[\dX*][\dX*\s.,E+-]{3,}$/i,
    /^\d{1,2}\/\d{1,2}\/\d{4}$/,
    /^\d*$/,
    /\S/,
    /^/,
    amountOrNothing,
    amountOrNothing,
  ],
  reading: {
    ...{ accountName: 0, accountKey: [1], date: 2, dateOrder: 'MDY', checkNumber: 3 },
    amount: { kind: 'perCurrency', columns: { CAD: 6, USD: 7 } },
    // The first text says what kind of payment it is, and the second who it went to. On a card the
    // second one is empty, and the first names the merchant.
    ...{ payee: [4], memo: [5], memoAsPayee: true },
  },
};

export const csvProfiles: readonly CsvProfile[] = [rbcCsv];

/** An OFX file describes itself, except for what a bank does differently from the specification. */
export const ofxProfiles: readonly OfxProfile[] = [
  {
    ...{ id: 'ca.rbc.ofx', bank: 'RBC', isVerified: false, kinds: ['cash', 'credit'] },
    names: /\brbc\b|\broyal bank of canada\b|\bbanque royale du canada\b/,
    flags: {
      // Owners report doubles after downloading the same days twice, as if the ids were new each
      // time. Nobody compared the ids themselves yet, so rows go by their content.
      idsUnstable: true,
      // NAME has the kind of payment, cut off at 32 characters. The payee is in MEMO.
      memoAsPayee: true,
      // Nothing says that its files turn the signs round.
      negate: false,
    },
  },
];

/** A file that looks like one of a bank, and how the profile would read it. */
export interface BankReading {
  id: string;
  bank: string;
  isVerified: boolean;
  /** It proves the signs, the dates and the decimals for these kinds of account. */
  provenKinds: readonly AccountKind[];
  mapping: ImportMapping;
}

const readingOf = (
  { id, bank, isVerified, kinds }: BuiltIn,
  mapping: ImportMapping,
  isCertain = true,
): BankReading => ({
  ...{ id, bank, isVerified, mapping },
  provenKinds: isVerified && isCertain ? kinds : [],
});

/** The rows that a file without names is recognised by. */
const shapeRows = 20;

/**
 * Finds the profile by the names of the columns, and without names by what the rows look like. Files
 * of two banks can look alike, so the latter proves nothing, whichever profile it is.
 */
export function readAsBank(
  layout: Pick<CsvMapping, 'delimiter' | 'skipRows' | 'hasHeader'>,
  columns: Column[],
  body: string[][],
  profiles = csvProfiles,
): (BankReading & { mapping: CsvMapping }) | null {
  // Some files have more commas than columns, and others leave out the last ones.
  const fits = (patterns: readonly RegExp[], cells: string[]) =>
    patterns.every((pattern, index) => pattern.test((cells[index] ?? '').trim())) &&
    cells.slice(patterns.length).every((cell) => cell.trim() === '');
  const found = profiles.find(({ header, row }) =>
    layout.hasHeader
      ? fits(
          header,
          columns.map((column) => column.header),
        )
      : row && body.slice(0, shapeRows).every((cells) => fits(row, cells)),
  );
  if (!found) return null;
  const mapping = csvMapping.parse({ format: 'csv', decimal: '.', ...layout, ...found.reading });
  return { ...readingOf(found, mapping, layout.hasHeader), mapping };
}

/** Finds the profile by the name of the bank, as the file or the owner's account has it. */
export function readOfxAsBank(
  names: (string | null | undefined)[],
  profiles = ofxProfiles,
): BankReading | null {
  const found = profiles.find((profile) =>
    names.some((name) => name && profile.names.test(foldText(name))),
  );
  return found ? readingOf(found, { format: 'ofx', ...found.flags }) : null;
}

const provable = ['sign', 'dateOrder', 'decimal'];

/**
 * What to ask when a file is read with a built-in profile. A verified one answers what the file
 * leaves open about its accounts. Any other has to be agreed to for each account, by a question
 * about the signs if there is one, because that shows a row of each account too.
 */
export function askAboutBank(
  asked: ImportQuestion[],
  bank: BankReading | null,
  mapping: ImportMapping,
  rows: ParsedRow[],
  accounts: AccountKinds,
): ImportQuestion[] {
  if (!bank || !isReadAs(bank, mapping)) return asked;
  const kinds = Object.values(accounts);
  if (kinds.length > 0 && kinds.every((kind) => bank.provenKinds.includes(kind))) {
    return asked.filter(({ about, reason }) => reason !== 'unproven' || !provable.includes(about));
  }
  if (asked.some(({ about, reason }) => about === 'sign' && reason === 'unproven')) return asked;
  const lines = exampleLines(rows);
  return [...asked, { about: 'bank', reason: 'unproven', lines, rows: rows.length }];
}

/** Whether a file is still read the way the profile says, and not in one that the owner chose. */
export const isReadAs = (bank: BankReading, mapping: ImportMapping | null) =>
  isDeepStrictEqual(mapping, bank.mapping);
