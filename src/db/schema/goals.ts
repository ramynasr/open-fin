import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import {
  colour,
  currency,
  date,
  flag,
  id,
  money,
  position,
  timestamp,
  timestamps,
} from './columns.ts';
import { transactions } from './transactions.ts';

export const goals = sqliteTable('goals', {
  id: id(),
  name: text().notNull(),
  icon: text(),
  colour: colour(),
  currency: currency(),
  targetAmount: money().notNull(),
  startDate: date().notNull(),
  targetDate: date(),
  /** Where contributions come from unless another account is chosen. */
  accountId: text().references(() => accounts.id, { onDelete: 'set null' }),
  /** `auto` works the monthly amount out from the target date. */
  contributionMode: text({ enum: ['auto', 'manual'] })
    .notNull()
    .default('auto'),
  monthlyAmount: money(),
  includeInPlan: flag(true),
  status: text({ enum: ['active', 'completed', 'archived'] })
    .notNull()
    .default('active'),
  completedAt: timestamp(),
  position: position(),
  notes: text(),
  ...timestamps(),
});

/** Money set aside for a goal, or released from it. No money moves between accounts. */
export const goalEntries = sqliteTable(
  'goal_entries',
  {
    id: id(),
    goalId: text()
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: date().notNull(),
    /** Always positive; `kind` says which way. */
    amount: money().notNull(),
    kind: text({
      enum: ['opening', 'contribute', 'withdraw_spent', 'withdraw_released'],
    }).notNull(),
    transactionId: text().references(() => transactions.id, { onDelete: 'set null' }),
    notes: text(),
    ...timestamps(),
  },
  (t) => [
    index('goal_entries_goal').on(t.goalId, t.date),
    index('goal_entries_account').on(t.accountId),
  ],
);
