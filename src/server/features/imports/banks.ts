import { isDeepStrictEqual } from 'node:util';
import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type CsvMapping,
  csvMapping,
  type FileAccount,
  type ImportMapping,
  type ImportQuestion,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { type BuiltIn, type CsvProfile, csvProfiles, ofxProfiles } from './bank-profiles.ts';
import type { Column } from './columns.ts';
import type { ParsedRow } from './parsed.ts';

/*
 * Finds the built-in profile for a file, and what to ask because of it. A profile proposes how to
 * read a file and settles nothing, until it is verified. See "Built-in profiles" in
 * docs/import-profiles.md.
 */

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

type Layout = Pick<CsvMapping, 'delimiter' | 'skipRows' | 'hasHeader'>;

/** Where a file has the columns of a profile, or null when it has others. */
function placesOf(
  { header, row, isLoose }: CsvProfile,
  { hasHeader }: Layout,
  columns: Column[],
  body: string[][],
): number[] | null {
  const patterns = hasHeader ? header : row;
  if (!patterns) return null;
  if (hasHeader && isLoose) {
    const places = patterns.map((pattern) =>
      columns.flatMap(({ index, header }) => (pattern.test(header) ? [index] : [])),
    );
    return places.every(({ length }) => length === 1) ? places.flat() : null;
  }
  // Some files have more commas than columns, and others leave out the last ones.
  const fits = (cells: string[]) =>
    patterns.every((pattern, index) => pattern.test((cells[index] ?? '').trim())) &&
    cells.slice(patterns.length).every((cell) => cell.trim() === '');
  const lines = hasHeader ? [columns.map(({ header }) => header)] : body.slice(0, shapeRows);
  return lines.every(fits) ? patterns.map((_, index) => index) : null;
}

/**
 * Finds the profile by the names of the columns, and without names by what the rows look like. Files
 * of two banks can look alike, so the latter proves nothing, whichever profile it is. The bank of the
 * account comes first. Without it, a file that fits two profiles gets neither, and `alike` has those
 * that would do for an account at their bank.
 */
export function readAsBank(
  layout: Layout,
  columns: Column[],
  body: string[][],
  institutions: string[] = [],
  profiles = csvProfiles,
): { bank: (BankReading & { mapping: CsvMapping }) | null; alike: string[] } {
  const fitting = profiles.flatMap((profile) => {
    const places = placesOf(profile, layout, columns, body);
    return places ? [{ profile, places }] : [];
  });
  const own = fitting.filter(({ profile }) => isAt(profile, institutions));
  const sure = fitting.filter(({ profile }) => !profile.isCommon);
  const found = own[0] ?? (sure.length === 1 ? sure[0] : undefined);
  if (!found) return { bank: null, alike: fitting.map(({ profile }) => profile.id) };
  const { profile, places } = found;
  const read = profile.read(...places);
  const mapping = csvMapping.parse({ format: 'csv', decimal: '.', ...layout, ...read });
  return { bank: { ...readingOf(profile, mapping, layout.hasHeader), mapping }, alike: [] };
}

/** Whether one of these is what the owner or a file calls the bank. */
export const isAt = (
  { names }: Pick<BuiltIn, 'names'>,
  institutions: (string | null | undefined)[],
) => institutions.some((name) => name && names.test(foldText(name)));

/** Finds the profile by the name of the bank, as the file or the owner's account has it. */
export function readOfxAsBank(
  names: (string | null | undefined)[],
  profiles = ofxProfiles,
): BankReading | null {
  const found = profiles.find((profile) => isAt(profile, names));
  return found ? readingOf(found, { format: 'ofx', ...found.flags }) : null;
}

/**
 * What to ask when a file is read with a built-in profile. For the kinds of account that a verified
 * one speaks for, it answers what the file leaves open. For every other account the owner has to
 * agree to it once. A question about the signs of all of it does for that, as it shows rows too.
 */
export function askAboutBank(
  asked: ImportQuestion[],
  bank: BankReading | null,
  mapping: ImportMapping,
  rows: ParsedRow[],
  kindOf: (account: FileAccount) => AccountKind | undefined,
): ImportQuestion[] {
  if (!bank || !isReadAs(bank, mapping)) return asked;
  const isProven = (account: FileAccount) => {
    const kind = kindOf(account);
    return kind !== undefined && bank.provenKinds.includes(kind);
  };
  const moved = rows.filter(({ amount }) => amount);
  const accounts = [
    ...Map.groupBy(moved, ({ accountKey, currency }) => JSON.stringify([accountKey, currency])),
  ].map(([, own]) => {
    const { accountKey, currency } = own[0] as ParsedRow;
    return { account: { accountKey, currency }, own };
  });
  // The days and the cents are written alike in the whole file.
  const isAllProven = accounts.length > 0 && accounts.every(({ account }) => isProven(account));
  const left = asked.filter(({ about, reason, account }) => {
    if (reason !== 'unproven') return true;
    if (about === 'dateOrder' || about === 'decimal') return !isAllProven;
    return about !== 'sign' || !account || !isProven(account);
  });
  const isAsked = ({ accountKey, currency }: FileAccount) =>
    left.some(
      ({ about, reason, account }) =>
        about === 'sign' &&
        reason === 'unproven' &&
        account?.accountKey === accountKey &&
        account.currency === currency,
    );
  return [
    ...left,
    ...accounts.flatMap(({ account, own }): ImportQuestion[] =>
      isProven(account) || isAsked(account)
        ? []
        : [
            {
              about: 'bank',
              reason: 'unproven',
              account,
              lines: exampleLines(own),
              rows: own.length,
            },
          ],
    ),
  ];
}

/** A row to tell by whether money went the right way, and one that went the other way if there is. */
function exampleLines(rows: ParsedRow[]): number[] {
  const [first] = rows;
  const other = rows.find(({ amount }) => (amount ?? 0) < 0 !== (first?.amount ?? 0) < 0);
  return [first, other].flatMap((row) => row?.line ?? []);
}

/** Whether a file is still read the way the profile says, and not in one that the owner chose. */
export const isReadAs = (bank: BankReading, mapping: ImportMapping | null) =>
  isDeepStrictEqual(mapping, bank.mapping);
