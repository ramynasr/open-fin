import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { RuleActions, RuleConditions } from '../../shared/rules.ts';
import { flag, id, json, position, timestamp, timestamps } from './columns.ts';

export const rules = sqliteTable(
  'rules',
  {
    id: id(),
    name: text().notNull(),
    /** Rules run from the lowest position up. */
    position: position(),
    enabled: flag(true),
    stopProcessing: flag(false),
    applyToManual: flag(false),
    conditions: json<RuleConditions>().notNull(),
    actions: json<RuleActions>().notNull(),
    matchCount: integer().notNull().default(0),
    lastMatchedAt: timestamp(),
    ...timestamps(),
  },
  (t) => [index('rules_position').on(t.position)],
);
