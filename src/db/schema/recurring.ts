import {
  type AnySQLiteColumn,
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { type Schedule, scheduleSchema } from '../../shared/recurrence.ts';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { createdAt, date, flag, id, money, timestamps } from './columns.ts';
import { payees } from './payees.ts';
import { transactions } from './transactions.ts';

/**
 * A schedule as JSON, checked each time it is read. Null is one that this version cannot read, so
 * that a damaged row stops nothing but itself. It cannot be written.
 */
const schedule = customType<{ data: Schedule | null; driverData: string }>({
  dataType: () => 'text',
  toDriver(value) {
    if (value === null) throw new Error('A series needs a schedule');
    return JSON.stringify(value);
  },
  fromDriver(text) {
    try {
      return scheduleSchema.safeParse(JSON.parse(text)).data ?? null;
    } catch {
      return null;
    }
  },
});

export const recurringSeries = sqliteTable('recurring_series', {
  id: id(),
  name: text().notNull(),
  kind: text({ enum: ['income', 'bill', 'subscription', 'transfer'] }).notNull(),
  payeeId: text().references(() => payees.id),
  /** In the bank's own sign: above zero for income, below for the others. */
  amount: money().notNull(),
  /** Where it is paid from or into. The account a transfer leaves. */
  accountId: text()
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  /** The receiving account of a transfer. */
  toAccountId: text().references(() => accounts.id, { onDelete: 'cascade' }),
  categoryId: text().references(() => categories.id),
  schedule: schedule().notNull(),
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
    /**
     * The amount is what the series had when this fell due, and nobody set it. False for amounts from
     * before this column, because nothing says where those came from.
     */
    amountIsKept: integer({ mode: 'boolean' }).notNull().default(false),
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
