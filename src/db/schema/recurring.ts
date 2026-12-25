import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { createdAt, date, flag, id, json, money, timestamps } from './columns.ts';
import { payees } from './payees.ts';
import { transactions } from './transactions.ts';

/** When a series falls due, counted from its start date. Weekdays run from 0, Sunday, to 6. */
export type Schedule =
  | { every: 'once' }
  | { every: 'day' | 'year'; interval: number }
  | { every: 'week'; interval: number; weekdays?: number[] }
  /** Quarterly is an interval of 3; twice a month is two days. A day past the end is the last. */
  | { every: 'month'; interval: number; days: number[] }
  /** `nths` are 1 to 5, or -1 for the last one in the month. */
  | { every: 'month'; interval: number; weekday: number; nths: number[] }
  /** The same `MM-DD` dates every year. */
  | { every: 'dates'; dates: string[] };

export const recurringSeries = sqliteTable('recurring_series', {
  id: id(),
  name: text().notNull(),
  kind: text({ enum: ['income', 'bill', 'subscription', 'transfer'] }).notNull(),
  payeeId: text().references(() => payees.id),
  amount: money().notNull(),
  accountId: text()
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  /** The receiving account of a transfer. */
  toAccountId: text().references(() => accounts.id, { onDelete: 'cascade' }),
  categoryId: text().references(() => categories.id),
  schedule: json<Schedule>().notNull(),
  startDate: date().notNull(),
  /** Set by hand or by ending the series, which keeps its history. */
  endDate: date(),
  matchMode: text({ enum: ['auto', 'any', 'exact', 'range'] })
    .notNull()
    .default('auto'),
  matchWindowDays: integer().notNull().default(10),
  excludeFromPlan: flag(false),
  excludeFromReports: flag(false),
  notes: text(),
  ...timestamps(),
});

/** One due date of a series. It is paid by the transaction whose `recurringOccurrenceId` is this. */
export const recurringOccurrences = sqliteTable(
  'recurring_occurrences',
  {
    id: id(),
    seriesId: text()
      .notNull()
      .references(() => recurringSeries.id, { onDelete: 'cascade' }),
    /** The date the schedule gave. It stays when the owner moves `dueDate`. */
    scheduledDate: date().notNull(),
    dueDate: date().notNull(),
    /** Null uses the series amount. */
    amount: money(),
    /** Overdue is not stored: it is open with a due date in the past. */
    status: text({ enum: ['open', 'paid', 'dismissed'] })
      .notNull()
      .default('open'),
    /** Null follows the series. */
    excludeFromPlan: integer({ mode: 'boolean' }),
    notes: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('recurring_occurrences_scheduled').on(t.seriesId, t.scheduledDate),
    index('recurring_occurrences_due').on(t.dueDate, t.status),
  ],
);

/** Matches the owner undid, which must not be made again. */
export const recurringMatchRejections = sqliteTable(
  'recurring_match_rejections',
  {
    transactionId: text()
      .notNull()
      .references((): AnySQLiteColumn => transactions.id, { onDelete: 'cascade' }),
    occurrenceId: text()
      .notNull()
      .references(() => recurringOccurrences.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.transactionId, t.occurrenceId] })],
);

/** Detected patterns the owner said are not recurring. */
export const recurringDismissals = sqliteTable('recurring_dismissals', {
  id: id(),
  /** Identifies the pattern, for example payee, account and direction. */
  signature: text().notNull().unique(),
  ...timestamps(),
});
