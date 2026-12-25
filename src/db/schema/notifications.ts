import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, flag, id, json, timestamp, timestamps } from './columns.ts';

export const notificationRules = sqliteTable('notification_rules', {
  id: id(),
  /** Which check to run, for example `large_expense` or `low_balance`. One row for each. */
  kind: text().notNull().unique(),
  enabled: flag(true),
  /** The check's own settings: thresholds, accounts, days ahead. */
  settings: json<Record<string, unknown>>().notNull().default({}),
  /**
   * Since when the check tells what is new. Null until it has looked at how things are, which it does
   * without a word when it is switched on and after a pause.
   */
  since: timestamp(),
  ...timestamps(),
});

/**
 * What each check knows already. It outlives the notices, which are cleared away in time, so that
 * nothing is told a second time. See src/server/lib/notices.ts.
 */
export const notificationMarks = sqliteTable(
  'notification_marks',
  {
    kind: text().notNull(),
    /** What the news is about, for example the id of a transaction. */
    subject: text().notNull(),
    /** Empty for news that does not come back every month or so. */
    period: text().notNull(),
    /** Whether it was so when the check last looked. */
    holds: flag(true),
    /** How often it has become so. */
    times: integer().notNull().default(1),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.subject, t.period] })],
);

export const notifications = sqliteTable(
  'notifications',
  {
    id: id(),
    ruleId: text().references(() => notificationRules.id, { onDelete: 'set null' }),
    kind: text().notNull(),
    /** Never holds an amount, because it is shown when amounts are hidden. */
    title: text().notNull(),
    /** A `NoticeText` as JSON, whose amounts and dates the page writes. */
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
