import type { AccountKind } from '../../../shared/accounts.ts';
import type { CsvMapping, ofxMapping } from '../../../shared/imports.ts';

/*
 * How the files of some banks in Canada are written. None of it comes from the banks, so every
 * profile is a proposal. See "Built-in profiles" in docs/import-profiles.md.
 */

interface Bank {
  /** The name the owner sees. */
  bank: string;
  /** Fits what a file or the owner calls the bank, in small letters and without accents. */
  names: RegExp;
  /** How many days back its site lets the owner download, where someone wrote that down. */
  daysBack?: Partial<Record<AccountKind, number>>;
}

export interface BuiltIn extends Bank {
  id: string;
  /**
   * True once it was checked with a file that the bank itself made, and never because of
   * documentation, the settings of another program or what someone remembers. A verified profile
   * proves the signs, so a wrong one turns someone's money round without a question.
   */
  isVerified: boolean;
  /** The kinds of account that it speaks for. */
  kinds: readonly AccountKind[];
}

export type Reading = Partial<CsvMapping> & Pick<CsvMapping, 'date' | 'dateOrder' | 'amount'>;

export interface CsvProfile extends BuiltIn {
  /** The names of the columns, in small letters and without accents and marks. */
  header?: readonly RegExp[];
  /** They can be in any order and among others. Otherwise a file has these columns and no more. */
  isLoose?: true;
  /** What the cells of every row look like, to know a file without names. */
  row?: readonly RegExp[];
  /** Files of other banks look the same, so it is only for an account at this one. */
  isCommon?: true;
  /** Is given the places of the columns above, in that order. */
  read: (...columns: number[]) => Reading;
}

export interface OfxProfile extends BuiltIn {
  flags: Omit<ReturnType<typeof ofxMapping.parse>, 'format'>;
}

const amount = /^(?:[-+(]?\s?\$?\s?\d[\d\s.,]*\$?\)?-?)$/;
const amountOrNothing = new RegExp(`${amount.source}|^$`);
const code = /^\d*$/;
const text = /\S/;
const anything = /^/;
/** Which of the two comes first is not certain, so `dateOrder` stays a question. */
const slashedDay = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
const maskedNumber = /^(?=.*[X*]{2})[\dX* -]{8,}$/i;

const cash = ['cash'] as const;
const credit = ['credit'] as const;
const both = ['cash', 'credit'] as const;

const rbc: Bank = {
  bank: 'RBC',
  names: /\brbc\b|\broyal bank of canada\b|\bbanque royale du canada\b/,
  // On a card it only goes to the last statement.
  daysBack: { cash: 90, credit: 30 },
};
const td: Bank = {
  bank: 'TD',
  names: /\btd\b|\btoronto dominion\b/,
  daysBack: { cash: 120, credit: 120 },
};
const cibc = { bank: 'CIBC', names: /\bcibc\b/ };
const simplii = { bank: 'Simplii', names: /\bsimplii\b/ };
const scotia = {
  bank: 'Scotiabank',
  names: /\bscotia ?bank\b|\bbank of nova scotia\b|\bbanque scotia\b/,
};
const bmo = { bank: 'BMO', names: /\bbmo\b|\bbank of montreal\b|\bbanque de montreal\b/ };
const national = {
  bank: 'National Bank',
  names: /\bnational bank of canada\b|^national bank$|\bbanque nationale\b|\bbnc\b/,
};
const desjardins = { bank: 'Desjardins', names: /\bdesjardins\b/ };
const tangerine = { bank: 'Tangerine', names: /\btangerine\b/ };
const eq = { bank: 'EQ Bank', names: /\beq bank\b|\bbanque eq\b|\bequitable bank\b/ };
const wealthsimple = { bank: 'Wealthsimple', names: /\bwealthsimple\b/ };
const amex = { bank: 'American Express', names: /\bamex\b|\bamerican express\b/ };
const pc = { bank: 'PC Financial', names: /\bpc (?:financial|bank)\b|\bpresident.?s choice\b/ };
const rogers = { bank: 'Rogers Bank', names: /\brogers\b/ };
const capitalOne = { bank: 'Capital One', names: /\bcapital one\b/ };

const unverified = { isVerified: false };

export const csvProfiles: readonly CsvProfile[] = [
  /*
   * One file for all accounts, with a column for each currency. The English names come from three
   * sources that agree. The French ones are not certain, so only what they have in common is asked
   * for, each in its place.
   */
  {
    ...{ id: 'ca.rbc.csv', ...rbc, ...unverified, kinds: both },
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
      ...[slashedDay, code, text, anything, amountOrNothing, amountOrNothing],
    ],
    read: (accountName, accountKey, date, checkNumber, first, second, CAD, USD) => ({
      ...{ accountName, accountKey: [accountKey], date, dateOrder: 'MDY', checkNumber },
      amount: { kind: 'perCurrency', columns: { CAD, USD } },
      // The first text says what kind of payment it is, and the second who it went to. On a card the
      // second one is empty, and the first names the merchant.
      ...{ payee: [first], memo: [second], memoAsPayee: true },
    }),
  },
  // Accounts and cards. The texts are filled up with spaces.
  {
    ...{ id: 'ca.td.csv', ...td, ...unverified, kinds: both, isCommon: true },
    row: [slashedDay, text, amountOrNothing, amountOrNothing, amount],
    read: (date, payee, debit, credit, balance) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee], balance },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  {
    ...{ id: 'ca.cibc.csv', ...cibc, ...unverified, kinds: cash, isCommon: true },
    row: [/^\d{4}-\d\d-\d\d$/, text, amountOrNothing, amountOrNothing],
    read: (date, payee, debit, credit) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee] },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  // The same with the number of the card, which has stars in the middle.
  {
    ...{ id: 'ca.cibc.card.csv', ...cibc, ...unverified, kinds: credit },
    row: [/^\d{4}-\d\d-\d\d$/, text, amountOrNothing, amountOrNothing, maskedNumber],
    read: (date, payee, debit, credit, card) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], accountKey: [card] },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  {
    ...{ id: 'ca.simplii.csv', ...simplii, ...unverified, kinds: both },
    header: [/^(?:transaction )?date$/, /details|description/, /^funds out$/, /^funds in$/],
    read: (date, payee, debit, credit) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee] },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  {
    ...{ id: 'ca.scotia.csv', ...scotia, ...unverified, kinds: both, isLoose: true },
    header: [
      ...[/^date$/, /^description$/, /^sub description$/, /^status$/, /^type of transaction$/],
      ...[/^amount$/],
    ],
    read: (date, payee, memo, status, _type, column) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], memo: [memo], status },
      amount: { kind: 'signed', column },
    }),
  },
  // Before the site changed: an account, with a column of dashes, and a card.
  {
    ...{ id: 'ca.scotia.old-bank.csv', ...scotia, ...unverified, kinds: cash },
    row: [slashedDay, amount, /^-$/, anything, anything],
    read: (date, column, _dash, type, payee) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee, type] },
      amount: { kind: 'signed', column },
    }),
  },
  {
    ...{ id: 'ca.scotia.old-card.csv', ...scotia, ...unverified, kinds: credit, isCommon: true },
    row: [slashedDay, text, amount],
    read: (date, payee, column) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee] },
      amount: { kind: 'signed', column },
    }),
  },
  // The first column has the number of the owner's bank card, which is the same for each of their
  // accounts. It must not say which account a row belongs to.
  {
    ...{ id: 'ca.bmo.bank.csv', ...bmo, ...unverified, kinds: cash },
    header: [
      ...[/^first bank card$/, /^transaction type$/, /^date posted$/, /^transaction amount$/],
      ...[/^description$/],
    ],
    read: (_card, type, date, column, payee) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee, type] },
      amount: { kind: 'signed', column },
    }),
  },
  {
    ...{ id: 'ca.bmo.card.csv', ...bmo, ...unverified, kinds: credit },
    header: [
      ...[/^item$/, /^card$/, /^transaction date$/, /^posting date$/, /^transaction amount$/],
      ...[/^description$/],
    ],
    read: (_item, card, _day, date, column, payee) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], accountKey: [card] },
      ...{ amount: { kind: 'signed', column }, negate: true },
    }),
  },
  // The names of a dozen other files too. Its category is the bank's, not one of the owner's.
  {
    ...{ id: 'ca.national.csv', ...national, ...unverified, kinds: both, isCommon: true },
    header: [
      ...[/^date$/, /^description$/, /^categor(?:y|ie)$/, /^debit$/, /^credit$/],
      ...[/^(?:balance|solde)$/],
    ],
    read: (date, payee, _category, debit, credit, balance) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], balance },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  // Accounts of one member can share a number, so the code for the kind of account is part of what
  // tells them apart. The number comes last, as the owner sees that code and its last digits.
  {
    ...{ id: 'ca.desjardins.csv', ...desjardins, ...unverified, kinds: cash },
    row: [
      ...[/\p{L}/u, /^[\d-]{3,}$/, /^\p{L}{2,3}\d{0,2}$/u, /^\d{4}\/\d\d\/\d\d$/, code, text, code],
      ...[amountOrNothing, amountOrNothing, amountOrNothing, amountOrNothing, amountOrNothing],
      ...[amountOrNothing, amountOrNothing],
    ],
    read: (branch, account, type, date, _sequence, payee, checkNumber, debit, credit, ...more) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], checkNumber, balance: more.at(-1) ?? null },
      ...{ accountName: type, accountKey: [branch, type, account] },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
  {
    ...{ id: 'ca.tangerine.csv', ...tangerine, ...unverified, kinds: both },
    header: [/^(?:transaction )?date$/, /^transaction$/, /^name$/, /^memo$/, /^amount$/],
    read: (date, _type, payee, memo, column) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee, memo] },
      amount: { kind: 'signed', column },
    }),
  },
  {
    ...{ id: 'ca.eq.csv', ...eq, ...unverified, kinds: cash },
    header: [/^transfer date$/, /^description$/, /^amount$/, /^balance$/],
    read: (date, payee, column, balance) => ({
      ...{ date, dateOrder: 'DMY', payee: [payee], balance },
      amount: { kind: 'signed', column },
    }),
  },
  {
    ...{ id: 'ca.wealthsimple.csv', ...wealthsimple, ...unverified, kinds: cash },
    header: [/^date$/, /^transaction$/, /^description$/, /^amount$/, /^balance$/],
    read: (date, _type, payee, column, balance) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], balance },
      amount: { kind: 'signed', column },
    }),
  },
  // What was bought is positive, in the old files and in the new ones.
  {
    ...{ id: 'ca.amex.csv', ...amex, ...unverified, kinds: credit, isLoose: true },
    header: [/^date$/, /^date processed$/, /^description$/, /^card ?member$/, /^amount$/],
    read: (_day, date, payee, _member, column) => ({
      ...{ date, dateOrder: 'DMY', payee: [payee] },
      ...{ amount: { kind: 'signed', column }, negate: true },
    }),
  },
  {
    ...{ id: 'ca.amex.old.csv', ...amex, ...unverified, kinds: credit },
    row: [slashedDay, /^reference/i, amount, text, anything, anything],
    read: (date, externalId, column, payee) => ({
      ...{ date, dateOrder: 'MDY', externalId, payee: [payee] },
      ...{ amount: { kind: 'signed', column }, negate: true },
    }),
  },
  {
    ...{ id: 'ca.pcfinancial.csv', ...pc, ...unverified, kinds: both },
    header: [
      ...[/^description$/, /^type$/, /^card ?holder name$/, /^date$/, /^time$/],
      ...[/^amount$/],
    ],
    read: (payee, _type, _holder, date, _time, column) => ({
      ...{ date, dateOrder: 'MDY', payee: [payee] },
      amount: { kind: 'signed', column },
    }),
  },
  // It has rows that are only authorised, which have no posted day yet, so the other one is read.
  // The kind of activity is no guide: money back on a purchase is called a purchase too.
  {
    ...{ id: 'ca.rogers.csv', ...rogers, ...unverified, kinds: credit, isLoose: true },
    header: [
      ...[/^(?:transaction )?date$/, /^reference number$/, /^activity type$/, /status$/],
      ...[/^merchant name$/, /^amount$/],
    ],
    read: (date, externalId, _type, status, payee, column) => ({
      ...{ date, dateOrder: 'YMD', externalId, status, payee: [payee] },
      ...{ amount: { kind: 'signed', column }, negate: true },
    }),
  },
  {
    ...{ id: 'ca.capitalone.csv', ...capitalOne, ...unverified, kinds: credit },
    header: [
      ...[/^transaction date$/, /^posted date$/, /^card\b/, /^description$/, /^category$/],
      ...[/^debit$/, /^credit$/],
    ],
    read: (_day, date, card, payee, _category, debit, credit) => ({
      ...{ date, dateOrder: 'YMD', payee: [payee], accountKey: [card] },
      amount: { kind: 'debitCredit', debit, credit },
    }),
  },
];

/** An OFX file describes itself, except for what a bank does differently from the specification. */
export const ofxProfiles: readonly OfxProfile[] = [
  {
    ...{ id: 'ca.rbc.ofx', ...rbc, ...unverified, kinds: both },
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
  {
    ...{ id: 'ca.tangerine.ofx', ...tangerine, ...unverified, kinds: both },
    flags: {
      // Owners report rows that share an id. Whoever goes by the ids loses all but one of them.
      idsUnstable: true,
      memoAsPayee: false,
      negate: false,
    },
  },
  {
    ...{ id: 'ca.pcfinancial.ofx', ...pc, ...unverified, kinds: both },
    flags: {
      idsUnstable: false,
      memoAsPayee: false,
      // Some files had the signs the wrong way round, and nobody knows whether they still do. The
      // owner is shown a row of each way before the first import, which is what this profile is for.
      negate: false,
    },
  },
];
