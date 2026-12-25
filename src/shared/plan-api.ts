import { z } from 'zod';
import { type DateRange, monthKey } from './dates.ts';
import { idSchema } from './ids.ts';
import type { LedgerLine } from './ledger.ts';
import { type Currency, currencySchema } from './money.ts';
import {
  type CurrencyPlan,
  estimateModes,
  type PlannedRow,
  type PlannedSection,
  type PlanSettings,
  type PlanState,
  planSections,
} from './plan.ts';
import { pageQuery } from './reports.ts';

/* What `/api/plan` takes and gives. The arithmetic is in plan.ts. */

const size = z.int('Enter an amount').min(0, 'Enter an amount of zero or more');
/** Above zero for money that is left over, below for money that is spent already. */
const carried = z.int('Enter an amount');
/** The `version` of what the change was made from. It gets a 409 `plan_changed` when that is outdated. */
const version = z.string();

/** `GET /api/plan`. Without a month it is this one. */
export const planQuery = z.object({ month: monthKey.optional() });

const itemFields = {
  /** Null shows the name of the category. */
  name: z
    .string()
    .trim()
    .max(80, 'Use at most 80 characters')
    .transform((text) => text || null)
    .nullable(),
  categoryId: idSchema,
  target: size,
  rollover: z.boolean(),
};

/** `POST /api/plan/items` */
export const itemCreate = z
  .strictObject({
    ...itemFields,
    name: itemFields.name.default(null),
    rollover: itemFields.rollover.default(false),
    currency: currencySchema,
    startMonth: monthKey,
    /** Only for that month. */
    once: z.boolean().default(false),
    /** What it starts with. Left out, that is what an item that it carries on from has left, or nothing. */
    openingRollover: carried.optional(),
  })
  .refine(({ once, rollover }) => !(once && rollover), {
    message: 'What is planned for one month has no next month to roll over to',
    path: ['rollover'],
  });
export type ItemCreate = z.input<typeof itemCreate>;

/**
 * `PATCH /api/plan/items/:id`: from `month` on. The months before keep what they had, so the answer can
 * have another `id`: that of the item from then on.
 */
export const itemUpdate = z.strictObject(itemFields).partial().extend({ month: monthKey, version });
export type ItemUpdate = z.input<typeof itemUpdate>;

/** `PATCH /api/plan/items/:id/months/:month`: for that month alone. Null goes back to the usual. */
export const itemMonthUpdate = z
  .strictObject({
    target: size.nullable(),
    rolloverIn: carried.nullable(),
    /** Gives what is not spent back to the plan. */
    released: z.boolean(),
    skipped: z.boolean(),
  })
  .partial()
  .extend({ version });
export type ItemMonthUpdate = z.input<typeof itemMonthUpdate>;

/** `DELETE /api/plan/items/:id`: from `month` on. The months before stay as they are. */
export const itemEnd = z.strictObject({ month: monthKey, version });

/** `PATCH /api/plan/months/:month`. Null works income out again. */
export const monthUpdate = z.strictObject({
  currency: currencySchema,
  version,
  customIncome: size.nullable(),
});
export type MonthUpdate = z.input<typeof monthUpdate>;

/** `PUT /api/plan/settings` */
export const settingsUpdate = z
  .strictObject({
    currency: currencySchema,
    version,
    otherSpendingMode: z.enum(estimateModes),
    /** For `custom`. */
    otherSpendingAmount: size.nullable(),
    averageMonths: z.int().min(1).max(12),
    bufferPercent: z.int().min(1).max(100).nullable(),
  })
  .refine(
    ({ otherSpendingMode, otherSpendingAmount }) =>
      otherSpendingMode !== 'custom' || otherSpendingAmount !== null,
    { message: 'Enter an amount', path: ['otherSpendingAmount'] },
  );
export type SettingsUpdate = z.input<typeof settingsUpdate>;

const mark = z.enum(['income', 'bill']).nullable();
/**
 * `PUT /api/plan/transactions/:id`: counts a transaction that belongs to no series as income or as a bill.
 * Null takes that back. `before` is what the owner saw, and gets a 409 when it is no longer so.
 */
export const markUpdate = z.strictObject({ section: mark, before: mark });
export type MarkUpdate = z.input<typeof markUpdate>;

/** `GET /api/plan/lines`: the lines behind a figure; see `PlanDrill`. */
export const planLinesQuery = pageQuery.extend({
  month: monthKey,
  currency: currencySchema,
  section: z.enum([...planSections, 'average']),
  key: z.union([idSchema, z.literal('none'), monthKey]).optional(),
});
export type PlanLinesQuery = z.output<typeof planLinesQuery>;

/** Goes with every change that starts from what is shown. */
interface Versioned {
  version: string;
}

export interface MonthPlan extends Omit<CurrencyPlan, 'planned'>, Versioned {
  planned: Omit<PlannedSection, 'rows' | 'skipped'> & {
    rows: (PlannedRow & Versioned)[];
    skipped: (PlannedSection['skipped'][number] & Versioned)[];
  };
  settings: PlanSettings & Versioned;
}

/** `GET /api/plan` */
export interface PlanAnswer {
  month: string;
  /** The day on the server, which decides about everything here. */
  today: string;
  state: PlanState;
  range: DateRange;
  /** The first and last month that has a plan. */
  first: string;
  last: string;
  /** Whether there are records of the whole month, a part of it from the day `since` on, or none. */
  records: { since: string | null; covers: 'all' | 'partly' | 'none' };
  /** Repeating items are known up to this day only, and it is before the end of the month. */
  missingAfter: string | null;
  /** At least one. The first is the one to show: one with figures, and among equals the owner's default. */
  currencies: MonthPlan[];
}

export interface PlanLine extends LedgerLine {
  /** What it counts for in its section. */
  counted: number;
  /** What was paid from goals, and is not in `counted`. */
  fromGoals: number;
  /** What went into goals and counts there, and is not in `counted`. */
  toGoals: number;
  /** Spending that the owner can count as a bill. A mark is for a whole split, which went out. */
  canBeBill: boolean;
}

export interface PlanLinesPage {
  /** Latest first. */
  items: PlanLine[];
  nextCursor: string | null;
  total: { currency: Currency; amount: number; count: number };
}
