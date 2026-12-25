import { z } from 'zod';
import { idSchema } from './ids.ts';
import { type Currency, currencySchema } from './money.ts';

/** Files larger than this are refused. */
export const maxFileBytes = 10 * 1024 * 1024;
export const maxFileRows = 50_000;

export const dateOrders = ['YMD', 'DMY', 'MDY'] as const;
export type DateOrder = (typeof dateOrders)[number];
export const delimiters = [',', ';', '\t', '|'] as const;
export type Delimiter = (typeof delimiters)[number];

/** A column of the file, counted from 0. */
const column = z.int().min(0).max(199);
const optionalColumn = column.nullable().default(null);
const columnList = z.array(column).max(10).default([]);

/** What a bank does differently from most, for CSV and OFX files alike. */
const quirks = {
  /** Turns every amount round, for files where money out is positive. */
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
      /** Sizes in two columns. The sign they carry does not matter. */
      z.strictObject({ kind: z.literal('debitCredit'), debit: column, credit: column }),
      /** A size, and a column that says which way the money went. */
      z.strictObject({
        kind: z.literal('typed'),
        column,
        type: column,
        /** The words in the type column for money out. Everything else is money in. */
        out: z.array(z.string().max(80)).min(1).max(50),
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

/** What the detection could not settle and the owner has to. */
export const importQuestions = ['date', 'amount', 'dateOrder', 'sign'] as const;
export type ImportQuestion = (typeof importQuestions)[number];

export const proposals = ['new', 'duplicate', 'match', 'deleted', 'invalid'] as const;
/**
 * `new`: not seen before. `duplicate`: already here. `match`: an existing transaction is probably
 * the same one, and gets the bank's details. `deleted`: the owner deleted it before. `invalid`:
 * cannot be read.
 */
export type Proposal = (typeof proposals)[number];
export const importActions = ['add', 'match', 'skip'] as const;
export type ImportAction = (typeof importActions)[number];

/** Why a row cannot be imported. */
export type RowProblem = 'date' | 'amount' | 'currency';
/**
 * `amount_changed`: the match will get the bank's amount. `split`, `transfer`: the amount differs
 * but is not changed, because it is split or mirrored in another account; the owner has to.
 * `id_repeated`: the bank's id also belongs to another transaction, so it was not used.
 */
export type RowNote = 'amount_changed' | 'split' | 'transfer' | 'id_repeated';

export interface ImportRow {
  /** Its line in the file, or its place in an OFX file, counted from 1. Names the row. */
  line: number;
  accountId: string;
  /** Null when it cannot be read. */
  date: string | null;
  amount: number | null;
  /** The bank's own text. */
  description: string | null;
  payeeName: string | null;
  categoryId: string | null;
  /** The category from the file that will be added with the import. */
  newCategory: string | null;
  tags: string[];
  notes: string | null;
  pending: boolean;
  proposal: Proposal;
  action: ImportAction;
  /** What the owner can choose from. */
  actions: ImportAction[];
  problem: RowProblem | null;
  rowNotes: RowNote[];
  /** The transaction it duplicates or matches. */
  existing: {
    id: string;
    date: string;
    amount: number;
    payeeName: string | null;
    pending: boolean;
    byHand: boolean;
  } | null;
}

/** An account the file speaks of. Files with one account that has no number give a single one. */
export interface ImportRoute {
  key: string;
  currency: Currency | null;
  rows: number;
  /** Undefined until someone chooses. Null leaves its rows out. */
  accountId?: string | null;
}

export interface ImportCategory {
  path: string;
  rows: number;
  categoryId: string | null;
  create: boolean;
  /** The path could be added: it has at most three levels. */
  canCreate: boolean;
}

export interface ImportColumn {
  index: number;
  name: string | null;
  samples: string[];
}

export interface ImportBalance {
  accountId: string;
  date: string;
  balance: number;
  /** The owner's own balance for that day stays. */
  kept: boolean;
}

/** Counts of rows. `restored` ones were deleted before, and `skipped` ones the owner left out. */
export interface ImportCounts {
  added: number;
  restored: number;
  matched: number;
  duplicate: number;
  deleted: number;
  skipped: number;
  invalid: number;
}

/** `moneyIn` and `moneyOut` are of the rows that will be added, per currency. */
export interface ImportSums {
  currency: Currency;
  moneyIn: number;
  moneyOut: number;
}

export type ImportStatus = 'preview' | 'committed' | 'undone' | 'failed' | 'discarded';

export interface ImportBatch {
  id: string;
  status: ImportStatus;
  source: 'file' | 'folder' | 'sync';
  fileName: string | null;
  accountIds: string[];
  firstDate: string | null;
  lastDate: string | null;
  counts: ImportCounts | null;
  createdAt: string;
  committedAt: string | null;
  undoneAt: string | null;
}

/** Everything about a waiting import but its rows. */
export interface ImportPreview extends ImportBatch {
  mapping: ImportMapping | null;
  mappingFrom: 'detected' | 'profile' | 'owner';
  profileName: string | null;
  questions: ImportQuestion[];
  columns: ImportColumn[];
  routes: ImportRoute[];
  categories: ImportCategory[];
  newTags: string[];
  balances: ImportBalance[];
  sums: ImportSums[];
  proposed: Record<Proposal, number>;
  /** Lines without a date, such as totals. */
  linesLeftOut: number;
  /** The file also has investments, which are not imported. */
  hasInvestments: boolean;
  /** The balance column does not agree with the amounts, so it is not used. */
  balanceDisagrees: boolean;
  /** The same file was imported before, then. */
  importedBefore: string | null;
}

export const importUpload = z.object({
  file: z.instanceof(File, { message: 'Choose a file' }),
  /** The account the owner started from. */
  accountId: idSchema.optional(),
});

/** Send only what changes. A new mapping or account clears the decisions on rows. */
export const importSetup = z.strictObject({
  mapping: importMapping.optional(),
  routes: z
    .array(
      z.strictObject({
        key: z.string().max(200),
        currency: currencySchema.nullable(),
        accountId: idSchema.nullable(),
      }),
    )
    .max(200)
    .optional(),
  categories: z
    .array(
      z.strictObject({
        path: z.string().max(500),
        categoryId: idSchema.nullable(),
        create: z.boolean(),
      }),
    )
    .max(2000)
    .optional(),
});
export type ImportSetup = z.infer<typeof importSetup>;

const lines = z.array(z.int().min(1)).max(maxFileRows);
/** Rows by line, or all with a proposal but some. */
export const importDecision = z.strictObject({
  action: z.enum(importActions),
  rows: z.union([
    z.strictObject({ lines }),
    z.strictObject({ proposal: z.enum(proposals).optional(), except: lines }),
  ]),
});
export type ImportDecision = z.infer<typeof importDecision>;

export const importRowsQuery = z.strictObject({
  proposal: z.enum(proposals).optional(),
  /** The last line of the page before. */
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

/** The counts the owner saw. When the records have changed since, nothing is imported. */
export const importCommit = z.strictObject({
  expect: z.strictObject({ added: z.int(), restored: z.int(), matched: z.int() }).optional(),
  /** Remembers the mapping under this name, for the next file like it. */
  profileName: z.string().trim().min(1).max(80).optional(),
});

export const importListQuery = z.strictObject({
  cursor: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** `edited` says what happens to added transactions the owner has worked on since. */
export const importUndo = z.strictObject({ edited: z.enum(['keep', 'remove']).optional() });

/** What undoing would do. */
export interface UndoPlan {
  /** Transactions that go, without the edited ones. */
  removed: number;
  /** Added ones the owner has changed, split or linked since. */
  edited: number;
  /** Existing ones that lose what the import gave them. */
  restored: number;
  /** Deleted ones that are deleted again. */
  deletedAgain: number;
  balances: number;
  /** Later imports that build on this one, and have to be undone first. */
  blockedBy: { id: string; fileName: string | null; committedAt: string | null }[];
}

export interface ImportProfile {
  id: string;
  name: string;
  accountId: string | null;
  mapping: ImportMapping;
  updatedAt: string;
}
