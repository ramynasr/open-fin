import { z } from 'zod';
import { addMonths, type DateRange, isoDate, periodOf, periodRange } from './dates.ts';
import { idSchema } from './ids.ts';
import { type Currency, moneySchema } from './money.ts';
import { type Schedule, scheduleSchema } from './recurrence.ts';
import type { TransferUndo } from './transfers.ts';

/** The order they are listed in. */
export const seriesKinds = ['income', 'bill', 'subscription', 'transfer'] as const;
export type SeriesKind = (typeof seriesKinds)[number];

export const matchModes = ['auto', 'any', 'exact', 'range'] as const;
export type MatchMode = (typeof matchModes)[number];

/** How far ahead occurrences are made, which covers this month and the 12 full ones after it. */
export const monthsAhead = 13;
/** How many days before or after its due date a transaction can still pay an occurrence. */
export const matchReach = 10;

/** Income is money in, everything else money out. A transfer is seen from the account it leaves. */
export const directionOf = (kind: SeriesKind): 1 | -1 => (kind === 'income' ? 1 : -1);

const within = (percent: number, expected: number, difference: number) =>
  100 * difference <= percent * Math.abs(expected);

/**
 * Whether an amount can pay for an expected one. Money the other way, such as a refund, never does.
 *
 * - `exact`: to the cent.
 * - `range`: up to 15% more or less.
 * - `auto`: up to 25% more or less, or up to 2.00 for small amounts. That lets a yearly raise, a new
 *   price and a change of tax through, and keeps apart two bills of one payee that are not alike.
 * - `any`: whatever it is.
 */
export function amountFits(mode: MatchMode, expected: number, amount: number): boolean {
  if (amount === 0 || Math.sign(amount) !== Math.sign(expected)) return false;
  const difference = Math.abs(amount - expected);
  switch (mode) {
    case 'any':
      return true;
    case 'exact':
      return difference === 0;
    case 'range':
      return within(15, expected, difference);
    case 'auto':
      return difference <= 200 || within(25, expected, difference);
  }
}

export const longestName = 80;

const optionalText = (longest: number) =>
  z
    .string()
    .trim()
    .max(longest, `Use at most ${longest} characters`)
    .transform((text) => text || null)
    .nullable();

/** A mistyped year such as 0202 is more likely than a series that old. */
const seriesDay = isoDate.refine((day) => day >= '1900-01-01', 'Choose a day after 1899');
const amount = moneySchema.refine((value) => value !== 0, 'Enter an amount');

const seriesFields = z.strictObject({
  /** Empty takes the name of the payee. */
  name: optionalText(longestName),
  kind: z.enum(seriesKinds),
  /** Finds the payee with this name, or adds one. Transactions are matched by it. */
  payeeName: z
    .string()
    .trim()
    .min(1, 'Enter who it is with')
    .max(200, 'Use at most 200 characters'),
  /** What to expect, below zero for money out. */
  amount,
  accountId: z.uuid('Choose an account'),
  /** Where a transfer arrives. Only a transfer has one, and it must. */
  toAccountId: idSchema.nullable(),
  /** A transfer without one gets the category for transfers. */
  categoryId: idSchema.nullable(),
  schedule: scheduleSchema,
  startDate: seriesDay,
  /** The last day it can fall due. */
  endDate: seriesDay.nullable(),
  matchMode: z.enum(matchModes),
  excludeFromPlan: z.boolean(),
  excludeFromReports: z.boolean(),
  notes: optionalText(2000),
});

/** `POST /api/recurring` */
export const seriesCreate = seriesFields.partial({
  name: true,
  toAccountId: true,
  categoryId: true,
  endDate: true,
  matchMode: true,
  excludeFromPlan: true,
  excludeFromReports: true,
  notes: true,
});
export type SeriesCreate = z.infer<typeof seriesCreate>;

/** `PATCH /api/recurring/:id`: only what changes. What is due from today on follows the change. */
export const seriesUpdate = seriesFields.partial();
export type SeriesUpdate = z.infer<typeof seriesUpdate>;

/** `PATCH /api/recurring/occurrences/:id`: this one alone. A null amount follows the series again. */
export const occurrenceUpdate = z
  .strictObject({
    dueDate: seriesDay,
    amount: amount.nullable(),
    excludeFromPlan: z.boolean().nullable(),
    notes: optionalText(2000),
  })
  .partial();
export type OccurrenceUpdate = z.infer<typeof occurrenceUpdate>;

/** `POST /api/recurring/occurrences/:id/pay` adds the transaction that pays it. */
export const occurrencePayment = z.strictObject({ date: seriesDay, amount });
export type OccurrencePayment = z.infer<typeof occurrencePayment>;

/** What to take back, besides the payment itself, when paying is undone. */
export interface PaymentUndo {
  /** The side of a transfer that arrives, when it was added too. */
  addedIds: string[];
  /** That side was there already. For `POST /api/transfers/undo`. */
  linked: TransferUndo | null;
}
export interface PaidOccurrence extends Occurrence {
  undo: PaymentUndo;
}

/** `POST /api/recurring/occurrences/:id/link` */
export const occurrenceLink = z.strictObject({ transactionId: idSchema });

/** `POST /api/recurring/occurrences/:id/unlink`: only this transaction, or whichever pays it now. */
export const occurrenceUnlink = z.object({ transactionId: idSchema.optional() });

/** `GET /api/recurring/occurrences/:id/payments`: what could be linked to it, or only what has a text. */
export const paymentQuery = z.object({ text: z.string().max(200).optional() });

/** A transaction that an occurrence can be linked to. */
export interface PaymentCandidate {
  id: string;
  date: string;
  amount: number;
  accountId: string;
  /** Its payee, or else the bank's own text. */
  name: string | null;
}

/** `GET /api/recurring/transactions/:id` */
export interface TransactionLinks {
  /** What it pays already. */
  paid: Occurrence | null;
  /** Otherwise what it could pay: of each series the open occurrence nearest to its date. */
  open: Occurrence[];
}

/** `GET /api/recurring/detected`: something that seems to repeat, and that no series is about. */
export interface DetectedSeries {
  /** Payee, account, direction and amount, for dismissing it. */
  key: string;
  payeeName: string;
  kind: SeriesKind;
  amount: number;
  currency: Currency;
  accountId: string;
  categoryId: string | null;
  schedule: Schedule;
  startDate: string;
  matchMode: MatchMode;
  /** As its latest payment is, by itself or with its account. What is out of reports is out of the plan. */
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
  /** How many payments it was found in, and the latest of them. */
  count: number;
  lastDate: string;
  /** The first date from today on that is not paid yet. */
  nextDate: string;
}

/** `POST /api/recurring/detected/dismiss` and `…/restore` */
export const detectedKey = z.strictObject({
  key: z.string().regex(/^[\da-f-]{36}:[\da-f-]{36}:(in|out):(any|-?\d+)$/, 'Not a pattern'),
});

export const occurrenceStatuses = ['open', 'paid', 'dismissed'] as const;
export type OccurrenceStatus = (typeof occurrenceStatuses)[number];

/**
 * `GET /api/recurring/occurrences`: those due in a range, both ends included. Without open ones from the
 * day an account of their series was closed.
 */
export const occurrenceQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  /**
   * Leaves out what was settled before this date: dismissed ones by the day they were due, and paid
   * ones by the day they were paid. Those are in the answer whatever day they were due, also after `to`.
   */
  settledFrom: isoDate.optional(),
  status: z.enum(occurrenceStatuses).optional(),
  seriesId: idSchema.optional(),
});
export type OccurrenceQuery = z.infer<typeof occurrenceQuery>;

/** `GET /api/recurring/occurrences` */
export interface OccurrenceList {
  /**
   * The last day for which dates have been made. What falls due after it is not in the answer, so an
   * empty list for a later range does not say that nothing falls due.
   */
  horizon: string;
  /** In the order they are due. */
  occurrences: Occurrence[];
}

/** How many days ahead the card on the overview looks. */
export const upcomingDays = 14;

/** `GET /api/recurring/upcoming`: what is overdue, and what falls due in the next `upcomingDays`. */
export interface Upcoming {
  /** The day it was worked out for, which the browser's own can differ from. */
  today: string;
  /** How many there are. `first` has the first few of them, in the order they are due. */
  count: number;
  first: UpcomingOccurrence[];
}

export interface UpcomingOccurrence
  extends Pick<
    Occurrence,
    'id' | 'seriesId' | 'name' | 'dueDate' | 'currency' | 'amount' | 'overdue'
  > {
  /** It can well be another amount: its series takes any, or some more or less. */
  isEstimate: boolean;
}

/** One due date of a series. */
export interface Occurrence {
  id: string;
  seriesId: string;
  /** From the series. */
  name: string;
  kind: SeriesKind;
  accountId: string;
  toAccountId: string | null;
  categoryId: string | null;
  currency: Currency;
  status: OccurrenceStatus;
  /** The date the schedule gave. */
  scheduledDate: string;
  dueDate: string;
  /** What it was expected to be: its own amount, or that of the series. */
  expected: number;
  /** The amount to count: that of the transaction once it is paid. */
  amount: number;
  /** Open, and due before today. */
  overdue: boolean;
  /**
   * It was changed by hand, so a change of the series leaves it alone. An amount of its own does not
   * count once it was due, because by then each one keeps the amount it had.
   */
  edited: boolean;
  /**
   * Its series ends before it, and nobody moved it there. It is paid or dismissed, and cannot be
   * restored (409 `after_end`).
   */
  afterEnd: boolean;
  /**
   * An account of its series was closed by this day, so nothing is due. It cannot be restored either
   * (409 `account_closed`), until that account is open again.
   */
  accountClosed: boolean;
  /** Its own choice, or that of the series. Neither knows about the account or the transaction. */
  excludeFromPlan: boolean;
  /** That of the series. */
  excludeFromReports: boolean;
  notes: string | null;
  /** What paid it. */
  transaction: { id: string; date: string; amount: number; accountId: string } | null;
}

export interface Series {
  id: string;
  name: string;
  kind: SeriesKind;
  payeeId: string | null;
  payeeName: string | null;
  amount: number;
  currency: Currency;
  accountId: string;
  toAccountId: string | null;
  categoryId: string | null;
  /** Null when what is stored cannot be read; see `problem`. */
  schedule: Schedule | null;
  startDate: string;
  endDate: string | null;
  matchMode: MatchMode;
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
  notes: string | null;
  /** Nothing falls due from today on. */
  ended: boolean;
  /**
   * Why no more dates are made (`schedule_unreadable`, until it gets another schedule), no transaction
   * can be matched (`no_payee`), or nothing is due from the day an account was closed (`account_closed`,
   * which is either account of a transfer).
   */
  problem: 'schedule_unreadable' | 'account_closed' | 'no_payee' | null;
  /** The first open occurrence from today on. */
  next: { id: string; dueDate: string; amount: number } | null;
  overdueCount: number;
  /** What the 12 full months after this one add up to. */
  yearly: number;
}

/** Plain sums of occurrences by kind, in the bank's own sign. Dismissed ones do not count. */
export interface KindTotals {
  currency: Currency;
  month: Record<SeriesKind, number>;
  year: Record<SeriesKind, number>;
}

/** `GET /api/recurring` */
export interface RecurringList {
  today: string;
  /** By kind and name. Ended ones are included. */
  series: Series[];
  /** The default currency first. Amounts in different currencies are never added up. */
  totals: KindTotals[];
}

/**
 * The months the totals are about: this one, and the 12 full ones after it. Counted by due date, so
 * that rent paid a day early stays in its month. Whole months hold every monthly bill exactly 12
 * times whatever day it is, which 365 days from today do not. A weekly bill counts as often as it
 * falls in them.
 */
export function totalRanges(today: string): { month: DateRange; year: DateRange } {
  const month = periodRange(periodOf(today, 'month'));
  const from = addMonths(month.from, 1);
  return { month, year: { from, to: periodRange(periodOf(addMonths(from, 11), 'month')).to } };
}
