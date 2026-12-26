import { z } from 'zod';
import type { Attachment } from './attachments.ts';
import { type Filter, filterSchema, noRecords, withPicked } from './filters.ts';
import { idSchema } from './ids.ts';
import {
  type ExclusionField,
  exclusionFields,
  manualFields,
  transactionFlags,
  transactionStatuses,
} from './lists.ts';
import type { Currency } from './money.ts';
import { longestPayeeName } from './payees.ts';
import type { Reference } from './reference.ts';
import { transferInput } from './transfers.ts';

export const sortKeys = ['date', 'amount', 'payee'] as const;
export const sortOrders = ['asc', 'desc'] as const;

/** `review` is what is left to do: rows that are not reviewed, or have no category. */
export const registerViews = ['review'] as const;
const view = z.enum(registerViews).optional();
/** What the register filters by: the filter every page has, and its own view. */
export type RegisterFilter = Filter & { view?: (typeof registerViews)[number] };
export const registerFilterSchema = filterSchema.safeExtend({ view });

/** The filter within one account, whatever it says about accounts itself. */
export const inAccount = ({ view, ...filter }: RegisterFilter, id: string): RegisterFilter => ({
  ...withPicked(filter, 'accounts', { wanted: { ...noRecords, ids: [id] }, left: noRecords }),
  view,
});

/** The account, when the filter leaves only one. */
export const onlyAccount = ({ accountIds = [], exclude }: Filter): string | undefined =>
  accountIds.length === 1 && !exclude?.includes('accounts') ? accountIds[0] : undefined;

/** `GET /api/transactions/totals` takes this besides the filter. */
export const transactionTotalsQuery = z.object({ view });

/** `GET /api/transactions` takes these besides the filter. */
export const transactionListQuery = z.object({
  view,
  /** By date, what is pending counts as later than everything that cleared. */
  sort: z.enum(sortKeys).default('date'),
  order: z.enum(sortOrders).default('desc'),
  /** The `nextCursor` of the page before, which must have had the same sort and order. */
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type TransactionListQuery = z.infer<typeof transactionListQuery>;

/** Text without space around it. Empty text is no text. */
const optionalText = (longest: number) =>
  z
    .string()
    .trim()
    .max(longest, `Use at most ${longest} characters`)
    .transform((text) => text || null)
    .nullable();

const fields = {
  date: z.iso.date('Choose a date'),
  accountId: z.uuid('Choose an account'),
  /** Minor units; negative is money out. */
  amount: z.int('Enter an amount'),
  /** Finds the payee with this name, or adds one. */
  payeeName: optionalText(longestPayeeName),
  categoryId: idSchema.nullable(),
  tagIds: z.array(idSchema),
  notes: optionalText(2000),
  status: z.enum(transactionStatuses),
  reviewed: z.boolean(),
  flag: z.enum(transactionFlags).nullable(),
  /** Left out, both are set for a transfer category and off for any other. */
  excludeFromPlan: z.boolean(),
  excludeFromReports: z.boolean(),
};

/** Better than `tagIds` for a change to tags that may be out of date: it leaves the others alone. */
const tagChanges = { addTagIds: z.array(idSchema), removeTagIds: z.array(idSchema) };

const { categoryId, notes, excludeFromPlan, excludeFromReports } = fields;
/**
 * A part of a split. One that is there already comes with its `id`, and besides its amount only
 * needs what changes.
 */
const partInput = z
  .strictObject({
    id: idSchema,
    amount: fields.amount,
    categoryId,
    tagIds: fields.tagIds,
    ...tagChanges,
    notes,
    excludeFromPlan,
    excludeFromReports,
    transfer: transferInput,
  })
  .partial()
  .required({ amount: true });
export type PartInput = z.infer<typeof partInput>;

export const mostParts = 200;

/** All parts of a split, which add up to its amount. None makes the transaction whole again. */
const parts = z
  .array(partInput)
  .max(mostParts, `Use at most ${mostParts} parts`)
  .refine(({ length }) => length !== 1, 'A split has at least two parts');

/** `POST /api/transactions`. What the owner enters by hand counts as reviewed unless it says no. */
export const transactionCreate = z
  .strictObject({ ...fields, parts, transfer: transferInput })
  .partial()
  .required({ date: true, accountId: true, amount: true });
export type TransactionCreate = z.infer<typeof transactionCreate>;

/**
 * `PATCH /api/transactions/:id`: only what changes. `tagIds` replaces every tag. `parts` replaces the
 * split, and existing parts that are left out go. The amount of a split changes along with them.
 * With `parts` go `amountBefore` and `partsBefore`, what the owner saw before the change. It is
 * refused with a 409 and the code `split_changed` when that is no longer what is stored. What
 * `transfer` stands for is linked last. A linked side takes its other side along to another date and,
 * in one currency, to another amount.
 */
export const transactionUpdate = z
  .strictObject({
    ...fields,
    ...tagChanges,
    parts,
    amountBefore: fields.amount,
    partsBefore: z.array(z.strictObject({ id: idSchema, amount: fields.amount })),
    transfer: transferInput,
  })
  .partial()
  .refine(
    ({ parts, amountBefore, partsBefore }) => !parts || (amountBefore !== undefined && partsBefore),
    'Send what the parts were made from in amountBefore and partsBefore',
  );
export type TransactionUpdate = z.infer<typeof transactionUpdate>;

/**
 * The rows an action is for, by their ids or as everything the register finds apart from `except`,
 * which holds ids of transactions. The id of a transaction means all of it, and the id of a part of
 * a split means that part alone. The lists can be long, so they go in the body of a request.
 */
const bulkTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rows'), ids: z.array(idSchema).min(1) }),
  z.strictObject({
    kind: z.literal('matching'),
    filter: filterSchema,
    view,
    except: z.array(idSchema).default([]),
  }),
]);
export type BulkTarget = z.infer<typeof bulkTarget>;

const bulkChanges = z
  .strictObject({
    payeeName: fields.payeeName,
    categoryId,
    ...tagChanges,
    notes,
    reviewed: fields.reviewed,
    flag: fields.flag,
    excludeFromPlan,
    excludeFromReports,
  })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Nothing to change');
export type BulkChanges = z.infer<typeof bulkChanges>;

/** `POST /api/transactions/bulk` */
export const bulkUpdate = z.strictObject({ target: bulkTarget, changes: bulkChanges });
/** `POST /api/transactions/bulk/delete` */
export const bulkDelete = z.strictObject({ target: bulkTarget });
/** `POST /api/transactions/bulk/delete/check` says beforehand what the owner may not expect. */
export interface BulkDeletionCheck {
  /** How many are linked, or have a part that is, to a transaction that is not deleted with them. */
  transferSides: number;
}
/** `POST /api/transactions/export`, for the selected rows. With GET it takes the filter instead. */
export const exportSelected = z.strictObject({ target: bulkTarget });
/** What the file of an export is called. */
export const exportName = (today: string) => `transactions-${today}.csv`;
/** `POST /api/transactions/bulk/restore`, with the ids that the deletion gave, or those chosen in the bin. */
export const bulkRestore = z.strictObject({ ids: z.array(idSchema).min(1) });

/** What a bulk change can change of a transaction or a part, besides its tags. */
const formerValues = z
  .strictObject({
    payeeId: idSchema.nullable(),
    categoryId,
    categorySource: z.enum(['manual', 'rule', 'import']).nullable(),
    // As they were, which may be longer than what the owner can enter.
    notes: z.string().nullable(),
    reviewed: fields.reviewed,
    flag: fields.flag,
    excludeFromPlan,
    excludeFromReports,
    derivedExclusions: z.array(z.enum(exclusionFields)),
  })
  .partial();

/** The parts of a split have these from it. */
const ofWhole = ['payeeId', 'reviewed', 'flag'] as const;

/** What a bulk change did to these transactions and parts, all of them the same. */
const changedLines = z
  .strictObject({
    ids: z.array(idSchema).min(1),
    /** The split that these are parts of. */
    parentId: idSchema.nullable(),
    before: formerValues,
    /** The same fields, as the change left them. */
    after: formerValues,
    addedTagIds: z.array(idSchema),
    removedTagIds: z.array(idSchema),
    /** All tags as the change left them, where it changed any. */
    tagIds: z.array(idSchema),
    /** What counts as set by hand since the change, and did not before. */
    marked: z.array(z.enum(manualFields)),
    /** The transfer they were linked in before the change. */
    transferId: idSchema.nullable(),
    /** The recurring occurrence that they pay because of the change. */
    paidOccurrenceId: idSchema.nullable(),
  })
  .refine(
    ({ before, after }) =>
      Object.keys(before).toSorted().join() === Object.keys(after).toSorted().join(),
    'Send the same fields in before and after',
  )
  .refine(
    ({ parentId, before }) => !parentId || !ofWhole.some((field) => field in before),
    'The payee, the flag and reviewed are those of the whole split',
  );
export type ChangedLines = z.infer<typeof changedLines>;

/** `POST /api/transactions/bulk/undo`, with the `undo` that the change answered. */
export const bulkUndo = z.strictObject({ lines: z.array(changedLines) });
export type BulkUndo = z.infer<typeof bulkUndo>;
/** Counts of transactions. */
export interface BulkUndone {
  changed: number;
  /** Those that have changed again since, or are gone. They stay as they are. */
  stayed: number;
}

/** Counts of transactions. */
export interface BulkResult {
  changed: number;
  /** Those of `changed` that are splits of which only the parts that were meant changed. */
  partly: number;
  skipped: {
    /** Picked by hand as a whole split, so its categories are chosen on its parts. */
    split: number;
    /** It was like that already. */
    unchanged: number;
    /** Ids of what was deleted since it was selected. */
    missing: number;
  };
  /** What undoes it. */
  undo: BulkUndo;
}

export interface BulkDeletion extends BulkDeletionCheck {
  /** What was deleted, to undo it with. */
  ids: string[];
  missing: number;
}

/** Counts of transactions. */
export interface BulkRestoration {
  changed: number;
  /** Those that came back without their transfer; see `RestoredTransaction`. */
  unlinked: number;
}

/** A transaction in the bin, with what tells it from the others. A split is there once, with its whole amount. */
export interface DeletedTransaction
  extends Pick<
    Transaction,
    'id' | 'accountId' | 'currency' | 'date' | 'amount' | 'payeeName' | 'originalDescription'
  > {
  /** When it was deleted, as a moment. */
  deletedAt: string;
  files: Pick<Attachment, 'id' | 'fileName'>[];
}

/** `POST /api/transactions/deleted/purge` deletes for good those of them that are in the bin. */
export const purgeInput = z.strictObject({ ids: z.array(idSchema).min(1) });
/** Counts of transactions. */
export interface PurgeResult {
  purged: number;
  /** Those that stay, because the owner is still asked whether their bank has posted them. */
  kept: number;
}

/** What a part of a split has of its own. */
export interface TransactionPart {
  id: string;
  amount: number;
  categoryId: string | null;
  notes: string | null;
  tagIds: string[];
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
  /** The exclusions that came with a transfer category and go when it does. */
  derivedExclusions: ExclusionField[];
  /** The other side, when this is one half of a move between two accounts and that is not deleted. */
  transfer: TransferLink | null;
}

export interface TransferLink {
  id: string;
  /** The whole transaction, also when only a part of it is linked. */
  transactionId: string;
  /** The part of a split that is linked, if it is one. */
  partId: string | null;
  accountId: string;
  /**
   * A new amount of one side goes to the other: both accounts have one currency, and the amounts are
   * each other's opposite. Otherwise each side keeps its own.
   */
  mirrorsAmount: boolean;
}

/** One movement on one account, with the parts it is split into, if any. */
export interface Transaction extends TransactionPart {
  accountId: string;
  /** That of its account, for its own amount, those of its parts and the balance. */
  currency: Currency;
  date: string;
  payeeId: string | null;
  payeeName: string | null;
  /** The bank's own text. */
  originalDescription: string | null;
  status: (typeof transactionStatuses)[number];
  reviewed: boolean;
  flag: (typeof transactionFlags)[number] | null;
  recurringOccurrenceId: string | null;
  /** How many files are attached. */
  files: number;
  /** Empty unless it is split. The category of a split is null, and each part has its own. */
  parts: TransactionPart[];
}

/** What `POST /api/transactions/:id/restore` answers. */
export interface RestoredTransaction extends Transaction {
  /** It was a side of a transfer whose sides no longer belong together. */
  unlinked: boolean;
}

/**
 * A row of the register. A filter finds lines, so it may find only some parts of a split;
 * `matchedAmount` is what those add up to. Otherwise it is the whole amount.
 */
export interface TransactionRow extends Transaction {
  matchedAmount: number;
  /** The parts that were found, when they are not all of it; otherwise null. */
  matchedPartIds: string[] | null;
  /**
   * What the account held after this row, in a list of one account by date; otherwise null. What is
   * pending comes last, on top of everything that cleared.
   */
  balance: number | null;
}

export interface TransactionPage {
  items: TransactionRow[];
  /** Null on the last page. */
  nextCursor: string | null;
}

/**
 * `GET /api/transactions/recent`: the first rows of the register, with the accounts and categories
 * that they name, so that they can be drawn without a second request.
 */
export interface RecentTransactions extends Pick<Reference, 'accounts' | 'categories'> {
  items: TransactionRow[];
}

/**
 * Plain sums of the lines a filter finds, transfers and excluded ones included. Each part of a split
 * counts by its own sign, so a split can add to both `in` and `out`.
 */
export interface AmountTotals {
  currency: Currency;
  /** Transactions, not lines. */
  count: number;
  /** Zero or more. */
  in: number;
  /** Zero or less. */
  out: number;
  net: number;
}

export interface TransactionTotals {
  count: number;
  /** Splits of which the filter finds some parts and not others. */
  partly: number;
  /** The default currency first. Amounts in different currencies are never added up. */
  currencies: AmountTotals[];
}
