import { z } from 'zod';
import { idSchema } from './ids.ts';
import { type ExclusionField, transactionFlags, transactionStatuses } from './lists.ts';
import type { Currency } from './money.ts';

export const sortKeys = ['date', 'amount', 'payee'] as const;
export const sortOrders = ['asc', 'desc'] as const;

/** `GET /api/transactions` takes these besides the filter. */
export const transactionListQuery = z.object({
  /** By date, what is pending comes before everything else, in either order. */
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
  payeeName: optionalText(200),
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

/** `POST /api/transactions`. What the owner enters by hand counts as reviewed unless it says no. */
export const transactionCreate = z
  .strictObject(fields)
  .partial()
  .required({ date: true, accountId: true, amount: true });
export type TransactionCreate = z.infer<typeof transactionCreate>;

/** Better than `tagIds` for a change to tags that may be out of date: it leaves the others alone. */
const tagChanges = { addTagIds: z.array(idSchema), removeTagIds: z.array(idSchema) };

/** `PATCH /api/transactions/:id`: only what changes. `tagIds` replaces every tag. */
export const transactionUpdate = z.strictObject({ ...fields, ...tagChanges }).partial();
export type TransactionUpdate = z.infer<typeof transactionUpdate>;

/** What a part of a split has of its own. */
export interface TransactionPart {
  id: string;
  amount: number;
  categoryId: string | null;
  notes: string | null;
  tagIds: string[];
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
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
}

/** One movement on one account, with the parts it is split into, if any. */
export interface Transaction extends TransactionPart {
  accountId: string;
  date: string;
  payeeId: string | null;
  payeeName: string | null;
  /** The bank's own text. */
  originalDescription: string | null;
  status: (typeof transactionStatuses)[number];
  reviewed: boolean;
  flag: (typeof transactionFlags)[number] | null;
  /** The exclusions that came with a transfer category and go when it does. */
  derivedExclusions: ExclusionField[];
  recurringOccurrenceId: string | null;
  /** Empty unless it is split. The category of a split is null, and each part has its own. */
  parts: TransactionPart[];
}

/** What `POST /api/transactions/:id/restore` answers. */
export interface RestoredTransaction extends Transaction {
  /** It was a side of a transfer whose other side has changed too much meanwhile. */
  unlinked: boolean;
}

/**
 * A row of the register. A filter finds lines, so it may find only some parts of a split;
 * `matchedAmount` is what those add up to. Otherwise it is the whole amount.
 */
export interface TransactionRow extends Transaction {
  matchedAmount: number;
}

export interface TransactionPage {
  items: TransactionRow[];
  /** Null on the last page. */
  nextCursor: string | null;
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
  /** The default currency first. Amounts in different currencies are never added up. */
  currencies: AmountTotals[];
}
