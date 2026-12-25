import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { colour, currency, id, json, money, position, timestamps } from './columns.ts';

export const trackers = sqliteTable('trackers', {
  id: id(),
  name: text().notNull(),
  kind: text({ enum: ['category', 'payee', 'tag'] }).notNull(),
  /** Ids of the `kind` above. A category includes its sub-categories. */
  itemIds: json<string[]>().notNull(),
  /** Null watches every account. */
  accountIds: json<string[]>(),
  currency: currency(),
  monthlyTarget: money(),
  nearTargetPercent: integer().notNull().default(80),
  /** How many finished months the average is of: 3, 6 or 12. */
  averageMonths: integer().notNull().default(6),
  colour: colour(),
  icon: text(),
  position: position(),
  ...timestamps(),
});
