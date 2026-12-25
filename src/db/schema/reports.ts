import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { flag, id, json, position, timestamps } from './columns.ts';

const saved = () => ({
  id: id(),
  name: text().notNull(),
  pinned: flag(false),
  position: position(),
  ...timestamps(),
});

/** Named searches in the register. */
export const savedFilters = sqliteTable('saved_filters', {
  ...saved(),
  filter: json<Record<string, unknown>>().notNull(),
});

/** Report type, range rule, filters, grouping and display choices. */
export const savedReports = sqliteTable('saved_reports', {
  ...saved(),
  config: json<Record<string, unknown>>().notNull(),
});
