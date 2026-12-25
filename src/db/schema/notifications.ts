import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, flag, id, json, timestamp, timestamps } from './columns.ts';

export const notificationRules = sqliteTable('notification_rules', {
  id: id(),
  /** Which check to run, for example `large_expense` or `low_balance`. */
  kind: text().notNull(),
  enabled: flag(true),
  /** The check's own settings: thresholds, accounts, days ahead. */
  settings: json<Record<string, unknown>>().notNull().default({}),
  ...timestamps(),
});

export const notifications = sqliteTable(
  'notifications',
  {
    id: id(),
    ruleId: text().references(() => notificationRules.id, { onDelete: 'set null' }),
    kind: text().notNull(),
    title: text().notNull(),
    body: text(),
    /** Page in the app that shows the cause. */
    link: text(),
    /** Rule, subject and period, so the same news is told once. */
    dedupeKey: text().notNull().unique(),
    readAt: timestamp(),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_created').on(t.createdAt)],
);
