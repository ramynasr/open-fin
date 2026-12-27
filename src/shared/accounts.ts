import { z } from 'zod';
import { type DateRange, isoDate } from './dates.ts';
import { idSchema } from './ids.ts';
import { accountKinds, accountTypes } from './lists.ts';
import { byCurrency, type Currency, currencies, currencySchema, moneySchema } from './money.ts';

export type AccountType = (typeof accountTypes)[number];
export type AccountKind = (typeof accountKinds)[number];

/** The database works the kind out in the same way, in the generated column `accounts.kind`. */
export const typesByKind = {
  cash: ['chequing', 'savings', 'cash'],
  credit: ['credit_card', 'line_of_credit'],
  loan: ['mortgage', 'loan'],
} as const satisfies Record<AccountKind, readonly AccountType[]>;

export const kindOf = (type: AccountType): AccountKind =>
  accountKinds.find((kind) => (typesByKind[kind] as readonly AccountType[]).includes(type)) ??
  'cash';

/** A mistyped year such as 0202 would otherwise make every series start there. */
const balanceDay = z.iso
  .date('Choose a day')
  .refine((day) => day >= '1900-01-01', 'Choose a day after 1899');

const details = z
  .strictObject({
    name: z.string().trim().min(1, 'Enter a name').max(80, 'Use at most 80 characters'),
    type: z.enum(accountTypes),
    institution: z
      .string()
      .trim()
      .max(80, 'Use at most 80 characters')
      .nullable()
      .transform((text) => text || null),
    currency: currencySchema,
    /** Only for the kind `credit`. */
    creditLimit: moneySchema.min(0).nullable(),
    /** Yearly rate in hundredths of a percent: 599 is 5.99%. */
    interestRateBps: z.int().min(0).max(10_000, 'Use at most 100%').nullable(),
    /** What the account held when `openingDate` began. Null counts its transactions from zero. */
    openingBalance: moneySchema.nullable(),
    openingDate: balanceDay.nullable(),
  })
  .partial();

/** The two opening fields belong together. A form may send the day alone, with a null balance. */
function checkOpening(
  { openingBalance, openingDate }: { openingBalance?: number | null; openingDate?: string | null },
  context: z.RefinementCtx,
) {
  const refuse = (field: string, message: string) =>
    context.addIssue({ code: 'custom', path: [field], message });
  if (typeof openingBalance === 'number' && !openingDate) {
    refuse('openingDate', 'Choose the day this balance is from');
  }
  if (openingDate && openingBalance === undefined) {
    refuse('openingBalance', 'Enter the balance of this day');
  }
}

export const accountCreate = details.required({ name: true, type: true }).superRefine(checkOpening);
export type AccountCreate = z.infer<typeof accountCreate>;

/** Send only what changes. */
export const accountUpdate = details
  .extend({
    closed: z.boolean(),
    hidden: z.boolean(),
    excludeFromPlan: z.boolean(),
    excludeFromReports: z.boolean(),
    excludeFromNetWorth: z.boolean(),
    /** The owner knows what another currency means for the transactions of the account. */
    currencyConfirmed: z.boolean(),
  })
  .partial()
  .superRefine(checkOpening);
export type AccountUpdate = z.infer<typeof accountUpdate>;

/** In the details of 409 `currency_in_use`: what another currency for the account would change. */
export const currencyUse = z.object({
  /** They keep their figures, also those in the bin, which can come back. A split counts once. */
  transactions: z.int(),
  /** Transfers in one currency now, which would be between two. */
  transfers: z.int(),
  // The others are left out when there are none.
  /** How many of the transactions are in the bin. */
  inBin: z.int().optional(),
  /** Transfers between two currencies now, which would be in one with two amounts that differ. */
  unequalTransfers: z.int().optional(),
  /** Payments of what repeats that would be in another currency than it. One series can have several. */
  reopened: z.int().optional(),
});
export type CurrencyUse = z.infer<typeof currencyUse>;

export const accountListQuery = z.strictObject({
  /** Adds closed and hidden accounts. */
  include: z.literal('hidden').optional(),
});

/** Without `from` the series starts at the account's first record, without `to` it ends today. */
export const accountQuery = z
  .strictObject({ from: isoDate.optional(), to: isoDate.optional() })
  .refine(({ from, to }) => !from || !to || from <= to, 'The range ends before it starts');

/** Accounts of one kind in their new order. Those left out, such as hidden ones, keep their place. */
export const accountOrder = z.strictObject({
  kind: z.enum(accountKinds),
  accountIds: z
    .array(idSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'An account is listed twice'),
});
export type AccountOrder = z.infer<typeof accountOrder>;

/** What the account held at the end of `date`. */
export const correctionCreate = z.strictObject({ date: balanceDay, balance: moneySchema });
export type CorrectionCreate = z.infer<typeof correctionCreate>;

/** The name guards against deleting the wrong account. */
export const accountDelete = z.strictObject({ name: z.string() });

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  kind: AccountKind;
  institution: string | null;
  currency: Currency;
  creditLimit: number | null;
  interestRateBps: number | null;
  openingBalance: number | null;
  openingDate: string | null;
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
  excludeFromNetWorth: boolean;
  closed: boolean;
  hidden: boolean;
  /** A split counts once. */
  transactionCount: number;
  /** Names of what repeats from or into this account, and is deleted with it. */
  recurring: string[];
  /** Names of the goals that have set money aside here, also when it was withdrawn since. */
  goals: string[];
  /** How many refunds should come, or came, into this account. They are deleted with it. */
  refunds: { expected: number; received: number };
  /** At the end of today. */
  balance: number;
  /** How far imports go, or null while there are none. */
  imported: {
    through: string;
    /** The last day on which a new download still joins up with that, as far as anyone knows. */
    until: string;
    daysBack: number;
    /** `soon` in the two weeks up to that day, and `late` after it, unless that was dismissed. */
    state: 'fine' | 'soon' | 'late';
  } | null;
  /** The part of the balance that is set aside for goals. */
  setAside: number;
  /** What is left of the balance. Below zero when less is there than was set aside. */
  available: number;
}

export interface ListedAccount extends Account {
  /** The balance on each of the last 90 days; null before the account's first record. */
  trend: (number | null)[];
}

export interface AccountGroup {
  kind: AccountKind;
  accounts: ListedAccount[];
  /** What the listed accounts add up to, one figure per currency. */
  subtotals: { currency: Currency; balance: number }[];
}

/** Puts accounts under their kind, in the order given, and adds them up, `first` before other currencies. */
export const groupAccounts = (accounts: ListedAccount[], first?: Currency): AccountGroup[] =>
  accountKinds.flatMap((kind) => {
    const members = accounts.filter((account) => account.kind === kind);
    const subtotals = currencies.toSorted(byCurrency(first)).flatMap((currency) => {
      const same = members.filter((account) => account.currency === currency);
      const balance = same.reduce((sum, account) => sum + account.balance, 0);
      return same.length > 0 ? [{ currency, balance }] : [];
    });
    return members.length > 0 ? [{ kind, accounts: members, subtotals }] : [];
  });

export interface AccountList {
  groups: AccountGroup[];
  /** Closed and hidden accounts, whether or not they are listed. */
  hiddenCount: number;
}

export interface BalanceCorrection extends CorrectionCreate {
  id: string;
  /** Only the owner's own can be removed. That of an import goes when the import is undone. */
  source: 'manual' | 'import';
}

export interface AccountDetail {
  account: Account;
  range: DateRange;
  /** At most about 180 days, evenly spread over the range and ending on its last day. */
  series: { date: string; balance: number | null }[];
  /** The owner's own and the balances from imports, latest first. */
  corrections: BalanceCorrection[];
}

/** What can still be borrowed. Null when no limit is known. */
export const availableCredit = ({ creditLimit, balance }: Account): number | null =>
  creditLimit === null ? null : creditLimit + balance;
