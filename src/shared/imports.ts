import { z } from 'zod';
import { isoDate } from './dates.ts';
import { idSchema } from './ids.ts';
import { type Currency, currencies } from './money.ts';

/** Files of a bank that are larger than this are refused. */
export const maxFileBytes = 10 * 1024 * 1024;
export const maxFileRows = 50_000;
/** The app's own export has the lines of many years, and more in each. */
export const maxOwnFileBytes = 25 * 1024 * 1024;
export const maxOwnFileRows = 100_000;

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
        columns: z.strictObject(
          Object.fromEntries(currencies.map((code) => [code, column.optional()])) as Record<
            Currency,
            z.ZodOptional<typeof column>
          >,
        ),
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
  /** What the file calls that account, such as "Chequing". Only shown. */
  accountName: optionalColumn,
  ...quirks,
});
export type CsvMapping = z.infer<typeof csvMapping>;

export const ofxMapping = z.strictObject({ format: z.literal('ofx'), ...quirks });
export type OfxMapping = z.infer<typeof ofxMapping>;
/** The app's own export of transactions. All of it is known, so there is nothing to choose. */
export const ownMapping = z.strictObject({ format: z.literal('open-fin') });
export const importMapping = z.discriminatedUnion('format', [csvMapping, ofxMapping, ownMapping]);
export type ImportMapping = z.infer<typeof importMapping>;
/** How the file of a bank is read. */
export type BankMapping = CsvMapping | OfxMapping;

/** An account as the file names it. */
export interface FileAccount {
  /** Empty when the file does not say, and never the whole number. */
  accountKey: string;
  currency: string | null;
}

/**
 * What can be wrong about the way a file is read. `words`: what a word in the type column means.
 * `rows`: single rows that the rest is fine without. `bank`: whether the bank's files are really
 * written the way its built-in profile says.
 */
export const questionSubjects = [
  'date',
  'dateOrder',
  'amount',
  'decimal',
  'sign',
  'words',
  'rows',
  'bank',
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
  /** The account it is about, for `sign` and `bank`, as each account needs its own answer. */
  account?: FileAccount;
  /** One or two rows that show it, and the first fifty of those that cannot be read. */
  lines: number[];
  /** How many rows it is about. The file proves the others. */
  rows: number;
}

/**
 * What keeps an import from being saved: an open question, an `account` to choose, or no rows to
 * save, which is `rows` with the reason `missing`. Whoever shows one it does not know can still name
 * its lines.
 */
export interface ImportBlocker extends Omit<ImportQuestion, 'about'> {
  about: ImportQuestion['about'] | 'account';
  /** What has to be settled first. Until then, an answer to this one is not taken. */
  waitsFor: ImportBlocker['about'][];
}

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
 * `other_currency`: the transaction is in an account of another currency by now, so it is left alone.
 * `id_repeated`: the bank's id also belongs to another transaction, so it was not used. `id_reused`:
 * it was used and the row is skipped, but its day, text or amount could be of another transaction.
 * Only in the app's own export: `differs`, the transaction with its id has another day, amount or
 * account now, and `split_part`, the file has only some parts of the split. `far_ahead`: its day is
 * more than a year from now, which is probably a mistake.
 */
export type RowNote =
  | 'amount_changed'
  | 'split'
  | 'transfer'
  | 'other_currency'
  | 'id_repeated'
  | 'id_reused'
  | 'differs'
  | 'split_part'
  | 'far_ahead';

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
  /** How many parts it is split into, which only the app's own export says. */
  parts: number;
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
    /** It is in an account of another currency than the row is for. */
    inOtherCurrency: boolean;
  } | null;
}

/** An account the file speaks of. Files with one account that has no number give a single one. */
export interface ImportRoute {
  /** A name, or what is kept of a number: its last four digits, "#" and three letters. */
  key: string;
  /** What the file calls the account. */
  name: string | null;
  /** Null when the file does not say. Rows in one that Open Fin does not have are left out. */
  currency: string | null;
  rows: number;
  /** Undefined until someone chooses. Null leaves its rows out. */
  accountId?: string | null;
  /** The account of the last file like this one, which names none. The owner has to agree to it. */
  suggestedId?: string;
}

export interface ImportCategory {
  path: string;
  rows: number;
  categoryId: string | null;
  create: boolean;
  /** The path could be added: it has at most three levels. */
  canCreate: boolean;
  /** It would be added, but no row takes it, so it is not. */
  isUnused?: true;
}

export interface ImportColumn {
  index: number;
  name: string | null;
  samples: string[];
  /** All its texts, when they are few enough to be the words for a direction. */
  words: string[];
}

export interface ImportBalance {
  accountId: string;
  date: string;
  balance: number;
  /** The owner's own balance for that day stays. */
  kept: boolean;
  /**
   * What the account would hold then without this balance, with the rows that come in and without what
   * is pending, as the bank counts it. Null when nothing is known of the account yet.
   */
  ledger: number | null;
}

/**
 * A balance in the file that is not kept, because it can be something else than what the account
 * holds. `left`: for a card or a loan it is above zero, as what is left to spend is. `available`: it
 * is the only one, and the bank calls it that.
 */
export interface BalanceLeftOut {
  accountId: string;
  reason: 'left' | 'available';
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
  /** The account the profile was saved for. */
  profileAccountId: string | null;
  /** The bank whose built-in profile the file is read with, if it is. */
  bank: { name: string; isVerified: boolean } | null;
  /** All that is still open. Empty when the import can be saved, and nothing else decides that. */
  blockers: ImportBlocker[];
  columns: ImportColumn[];
  routes: ImportRoute[];
  categories: ImportCategory[];
  newTags: string[];
  balances: ImportBalance[];
  balancesLeftOut: BalanceLeftOut[];
  /** Rows that are skipped because of a bank's id that may since be of another transaction. */
  reusedIds: number;
  /** Splits that come in with only some of their parts, because the file has no more of them. */
  splitParts: number;
  /** Rows that come in with a day more than a year from now. */
  rowsFarAhead: number;
  /** Rows that the page says something about, such as that the bank gave their id to others too. */
  notedRows: number;
  sums: ImportSums[];
  proposed: Record<Proposal, number>;
  /** Lines that are no rows, such as totals. Those that a blocker is about are not among them. */
  linesLeftOut: number;
  /** How many lines a CSV file has, up to the last that is not empty. Null for any other file. */
  fileLines: number | null;
  /** The account the owner started from, or chose for all of the file since. */
  startAccountId: string | null;
  /** The file also has investments, which are not imported. */
  hasInvestments: boolean;
  /** The balance column does not agree with the amounts, so it is not used. */
  balanceDisagrees: boolean;
  /** Rules that took too long, so they were left out for all rows. */
  slowRuleIds: string[];
  /** The same file was imported before, then. */
  importedBefore: string | null;
  /**
   * Stands for how the file is read, for which kinds of account, and for what will happen to each
   * row. Every change names the one that the owner had in view.
   */
  plan: string;
  /** Decisions on rows that no longer count, because the row became something else. */
  lapsed: number;
}

export const importUpload = z.object({
  file: z.instanceof(File, { message: 'Choose a file' }),
  /** The account the owner started from. */
  accountId: idSchema.optional(),
});

/**
 * The `plan` of the preview that the owner had in view. When that is no longer what the import would
 * do, nothing is changed, and the answer is 409 `preview_changed` with the preview as it is.
 */
const expect = z.string().min(1).max(100);

/**
 * Send only what changes. A list replaces the whole one sent before: a category or an account that
 * is left out goes back to what is found without the owner.
 */
export const importSetup = z.strictObject({
  expect,
  mapping: importMapping.optional(),
  /**
   * Questions that the owner says are right as the file is read with this change. One counts for its
   * reason and its account only, and for as long as what it is about stays the same. What is
   * `missing` has to be chosen instead.
   */
  answers: z
    .array(
      z.strictObject({
        about: z.enum(questionSubjects),
        reason: z.enum(questionReasons),
        account: z
          .strictObject({
            accountKey: z.string().max(200),
            currency: z.string().max(200).nullable(),
          })
          .optional(),
      }),
    )
    .max(1000)
    .optional(),
  routes: z
    .array(
      z.strictObject({
        key: z.string().max(200),
        currency: z.string().max(200).nullable(),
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

const lines = z.array(z.int().min(1)).max(maxOwnFileRows);
/** Rows by line, or all with a proposal but some. */
export const importDecision = z.strictObject({
  expect,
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

/** Saves the import as the owner saw it. */
export const importCommit = z.strictObject({
  expect,
  /**
   * Remembers the mapping under this name, for the next file like it. One that the owner checked is
   * remembered without a name too, so that no question comes twice.
   */
  profileName: z.string().trim().min(1, 'Give it a name').max(80).optional(),
});
export type ImportCommit = z.infer<typeof importCommit>;

export const importListQuery = z.strictObject({
  cursor: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** `edited` says what happens to transactions the owner has worked on since. */
export const importUndo = z.union([
  z.strictObject({}),
  /** `expect` is the `editedPlan` of the `UndoPlan` that the owner had in view. */
  z.strictObject({ edited: z.enum(['keep', 'remove']), expect }),
]);
export type ImportUndo = z.infer<typeof importUndo>;

/** What undoing would do. */
export interface UndoPlan {
  /** Transactions that go for good, also those that were deleted, without the edited ones. */
  removed: number;
  /** Added ones, and ones brought back, that the owner has changed, split or linked since. */
  edited: number;
  /** Stands for those as they are. Whoever says what happens to them names it. */
  editedPlan: string;
  /** Entries of goals that name one of those. They stay without that link when it goes. */
  goalEntries: { withdrawals: number; contributions: number };
  /** Expected refunds that have one of those as their credit. They are expected again when it goes. */
  refunds: number;
  /** Those that pay a bill or another recurring item which would not find them again by itself. */
  payments: number;
  /** Existing ones that lose what the import gave them. */
  restored: number;
  /** Deleted ones that are deleted again. */
  deletedAgain: number;
  /** Days whose balance is still that of the import. One that was given since stays. */
  balances: number;
  /**
   * What becomes of the saved way to read a file that this import taught something. Null when it stays
   * as it is. `name` is null when the owner gave it none, and `nameBefore` is the one it gets back,
   * when that is another. `losesName` when it has none then.
   */
  way: {
    name: string | null;
    isForgotten: boolean;
    nameBefore: string | null;
    losesName: boolean;
  } | null;
  /** Later imports that build on this one, and have to be undone first. */
  blockedBy: { id: string; fileName: string | null; committedAt: string | null }[];
}

/** One import that is no longer waiting. */
export interface SavedImport extends ImportBatch {
  /** Rules that took too long, so they were left out for all rows. */
  slowRuleIds: string[];
  /**
   * How many of its transactions stayed when it was undone, because the owner has worked on them and
   * wanted that. 0 while it is in place.
   */
  kept: number;
  /**
   * Balances of the file that the records did not come to with its rows, while it is in place. Never
   * any for a sync.
   */
  gaps: { accountId: string; date: string; balance: number; ledger: number }[];
}

export interface ImportProfile {
  id: string;
  name: string;
  accountId: string | null;
  mapping: ImportMapping;
  updatedAt: string;
  /** What tells it apart when the owner gave it no name: the first file it was saved with, and when. */
  unnamed: { fileName: string | null; savedAt: string } | null;
}

/** A folder on the machine that Open Fin runs on, from which it reads new files by itself. */
export const importFolder = z.strictObject({
  /** The whole path. Null when no folder is watched. */
  path: z.string().trim().min(1, 'Enter the folder').max(1000).nullable(),
  /** Saves what leaves nothing to ask or to look at. All else waits like an uploaded file. */
  autoSave: z.boolean(),
  /** Moves a file to `doneFolder` once it is imported. Files are never touched otherwise. */
  moveDone: z.boolean(),
});
export type ImportFolder = z.infer<typeof importFolder>;

/** The folder in the watched one that imported files are moved to. */
export const doneFolder = 'Imported';

/**
 * `new`: not read yet, as it may still be written. `copy`: the same file is here already, waiting or
 * imported. `failed`: it cannot be read. `stuck`: it is imported and could not be moved.
 */
export type FolderFileState = 'new' | 'copy' | 'failed' | 'stuck';

export interface ImportFolderStatus extends ImportFolder {
  /** Why the folder cannot be opened. Open Fin keeps trying. */
  error: string | null;
  /** Files there is something to say about. The others are in the list of imports. */
  files: { name: string; state: FolderFileState; message: string | null }[];
  /** When a file from the folder last became an import. */
  changedAt: string | null;
}

/** Dismisses the reminder to import again, for as long as `through` is the last day imported. */
export const importReminder = z.strictObject({ through: isoDate });
