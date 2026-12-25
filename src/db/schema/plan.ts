import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { categories } from './categories.ts';
import { currency, flag, id, money, month, position, timestamps } from './columns.ts';

/** One plan per currency, because amounts are never added across currencies. */
export const planSettings = sqliteTable('plan_settings', {
  currency: currency().primaryKey(),
  /** How future months estimate other spending. */
  otherSpendingMode: text({ enum: ['none', 'custom', 'average'] })
    .notNull()
    .default('none'),
  otherSpendingAmount: money(),
  averageMonths: integer().notNull().default(12),
  /** Added on top of the average. Null adds nothing. */
  bufferPercent: integer(),
  ...timestamps(),
});

/** Only months the owner changed have a row. */
export const planMonths = sqliteTable(
  'plan_months',
  {
    month: month().notNull(),
    currency: currency(),
    /** Null works income out from its sources. */
    customIncome: money(),
    notes: text(),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.month, t.currency] })],
);

export const plannedItems = sqliteTable(
  'planned_items',
  {
    id: id(),
    /** Null shows the category's name. */
    name: text(),
    /** Covers the category and everything under it. */
    categoryId: text()
      .notNull()
      .references(() => categories.id),
    currency: currency(),
    target: money().notNull(),
    startMonth: month().notNull(),
    /** The start month for a one-time item; null for one that goes on. */
    endMonth: month(),
    rollover: flag(false),
    openingRollover: money().notNull().default(0),
    position: position(),
    ...timestamps(),
  },
  (t) => [index('planned_items_category').on(t.categoryId)],
);

/** One month's differences from its planned item. */
export const plannedItemMonths = sqliteTable(
  'planned_item_months',
  {
    plannedItemId: text()
      .notNull()
      .references(() => plannedItems.id, { onDelete: 'cascade' }),
    month: month().notNull(),
    target: money(),
    rolloverIn: money(),
    /** Unspent money was given back to the plan. */
    released: flag(false),
    /** The item is left out this month. */
    skipped: flag(false),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.plannedItemId, t.month] })],
);
