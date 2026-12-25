import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { accountKinds, accountTypes } from '../../shared/lists.ts';
import {
  currency,
  date,
  flag,
  id,
  json,
  money,
  position,
  timestamp,
  timestamps,
} from './columns.ts';

export const accounts = sqliteTable(
  'accounts',
  {
    id: id(),
    name: text().notNull(),
    type: text({ enum: accountTypes }).notNull(),
    /** Worked out by the database from `type`, so the two cannot disagree. */
    kind: text({ enum: accountKinds })
      .notNull()
      .generatedAlwaysAs(
        sql`case when type in ('credit_card', 'line_of_credit') then 'credit' when type in ('mortgage', 'loan') then 'loan' else 'cash' end`,
      ),
    institution: text(),
    currency: currency(),
    creditLimit: money(),
    /** Yearly rate in hundredths of a percent: 599 is 5.99%. */
    interestRateBps: integer(),
    statementCloseDay: integer(),
    paymentDueDay: integer(),
    excludeFromPlan: flag(false),
    excludeFromReports: flag(false),
    excludeFromNetWorth: flag(false),
    closedAt: timestamp(),
    hidden: flag(false),
    sortOrder: position(),
    /** Account numbers and ids that import files use for this account. */
    importKeys: json<string[]>().notNull().default([]),
    /** Last day covered by an imported file. */
    importedThrough: date(),
    notes: text(),
    ...timestamps(),
  },
  (t) => [index('accounts_sort').on(t.sortOrder)],
);

/**
 * A known balance at the end of a day. All other balances are worked out from these. Write them
 * with `saveAnchor` or `setOpeningBalance` in src/server/lib/anchors.ts.
 */
export const accountBalanceAnchors = sqliteTable(
  'account_balance_anchors',
  {
    id: id(),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: date().notNull(),
    balance: money().notNull(),
    source: text({ enum: ['opening', 'manual', 'import', 'sync'] }).notNull(),
    /** Banks report posted money only, so theirs leave out what was pending that day. */
    includesPending: flag(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex('account_balance_anchors_day').on(t.accountId, t.date)],
);
