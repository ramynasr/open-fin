import { z } from 'zod';
import { currencySchema } from './money.ts';

export const maxFileRows = 50_000;

export const dateOrders = ['YMD', 'DMY', 'MDY'] as const;
export type DateOrder = (typeof dateOrders)[number];
export const delimiters = [',', ';', '\t', '|'] as const;
export type Delimiter = (typeof delimiters)[number];

/** A column of the file, counted from 0. */
const column = z.int().min(0).max(199);
const optionalColumn = column.nullable().default(null);
const columnList = z.array(column).max(10).default([]);

/** So many words fit in a mapping, for each way. */
export const maxWords = 50;

/** What a bank does differently from most, for CSV and OFX files alike. */
const quirks = {
  /** Turns every amount round that has no "CR" or "DR", for files where money out is positive. */
  negate: z.boolean().default(false),
  /** The bank gives new ids at each download, or the same one twice, so rows go by their content. */
  idsUnstable: z.boolean().default(false),
  /** The useful name is in the memo. */
  memoAsPayee: z.boolean().default(false),
};

/** How to read a CSV file. Documented for profiles in docs/import-profiles.md. */
export const csvMapping = z.strictObject({
  format: z.literal('csv'),
  delimiter: z.enum(delimiters),
  /** Lines before the header, or before the first row when there is no header. */
  skipRows: z.int().min(0).max(1000).default(0),
  hasHeader: z.boolean(),
  /** Null only in what was detected, when no column looks like one. */
  date: column.nullable(),
  /** Month names are understood in any order. */
  dateOrder: z.enum(dateOrders),
  decimal: z.enum(['.', ',']),
  amount: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('signed'), column }),
      /**
       * Sizes in two columns, with or without a minus. Where a column has both, the sign that most
       * of it carries is the usual one, and the other one is a reversal.
       */
      z.strictObject({ kind: z.literal('debitCredit'), debit: column, credit: column }),
      /** A size, read as above, and a column that says which way the money went. */
      z.strictObject({
        kind: z.literal('typed'),
        column,
        type: column,
        /** The words for each way. The amount of a row with any other word cannot be read. */
        out: z.array(z.string().max(80)).max(maxWords),
        in: z.array(z.string().max(80)).max(maxWords),
      }),
      /** A signed amount in the column of its currency. */
      z.strictObject({
        kind: z.literal('perCurrency'),
        columns: z.partialRecord(currencySchema, column),
      }),
    ])
    .nullable(),
  /** The first one that is not empty names the payee. */
  payee: columnList,
  /** More of the bank's text. */
  memo: columnList,
  category: optionalColumn,
  tags: optionalColumn,
  notes: optionalColumn,
  externalId: optionalColumn,
  checkNumber: optionalColumn,
  status: optionalColumn,
  /** The balance after each row. Used when it agrees with the amounts. */
  balance: optionalColumn,
  currency: optionalColumn,
  /** Which account a row belongs to, in files with several. */
  accountKey: columnList,
  ...quirks,
});
export type CsvMapping = z.infer<typeof csvMapping>;

export const ofxMapping = z.strictObject({ format: z.literal('ofx'), ...quirks });
export const importMapping = z.discriminatedUnion('format', [csvMapping, ofxMapping]);
export type ImportMapping = z.infer<typeof importMapping>;

/** An account as the file names it. */
export interface FileAccount {
  /** Empty when the file does not say. */
  accountKey: string;
  currency: string | null;
}

/**
 * What can be wrong about the way a file is read. `words`: what a word in the type column means.
 * `rows`: single rows that the rest is fine without.
 */
export const questionSubjects = [
  'date',
  'dateOrder',
  'amount',
  'decimal',
  'sign',
  'words',
  'rows',
] as const;
/**
 * Why the owner has to say it. `missing`: no column looks like it. `several`: more than one does.
 * `unproven`: nothing in the file can check it. `contradicted`: the file also says otherwise, or
 * its rows are not laid out alike.
 * `reversal`: single rows go against the rest of their column. `unread`: rows with money in them have
 * no day or no amount that can be read, so they are left out.
 */
export const questionReasons = [
  'missing',
  'several',
  'unproven',
  'contradicted',
  'reversal',
  'unread',
] as const;
export interface ImportQuestion {
  about: (typeof questionSubjects)[number];
  reason: (typeof questionReasons)[number];
  /** The account it is about. Only a question about the sign has one, as each account needs its own. */
  account?: FileAccount;
  /** One or two rows that show it, and the first fifty of those that cannot be read. */
  lines: number[];
  /** How many rows it is about. The file proves the others. */
  rows: number;
}

export const proposals = ['new', 'duplicate', 'match', 'deleted', 'invalid'] as const;
/**
 * `new`: not seen before. `duplicate`: already here. `match`: an existing transaction is probably
 * the same one, and gets the bank's details. `deleted`: the owner deleted it before. `invalid`:
 * cannot be read.
 */
export type Proposal = (typeof proposals)[number];
/**
 * `amount_changed`: the match will get the bank's amount. `split`, `transfer`: the amount differs
 * but is not changed, because it is split or mirrored in another account; the owner has to.
 * `id_repeated`: the bank's id also belongs to another transaction, so it was not used.
 */
export type RowNote = 'amount_changed' | 'split' | 'transfer' | 'id_repeated';

export interface ImportColumn {
  index: number;
  name: string | null;
  samples: string[];
  /** All its texts, when they are few enough to be the words for a direction. */
  words: string[];
}
