import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { flag, id, json, position, timestamp, timestamps } from './columns.ts';

/** Every condition that is present must hold. */
export interface RuleConditions {
  payee?: {
    field: 'payee' | 'original';
    match: 'contains' | 'exact' | 'starts_with' | 'regex';
    /** Any one group may match. Within a group, every keyword must appear, in order. */
    groups: string[][];
  };
  /** Any one of these accounts. */
  accountIds?: string[];
  /** Amounts are positive minor units; `max` is only for `between`. */
  amount?: {
    direction: 'in' | 'out';
    compare?: { is: 'equals' | 'between' | 'greater' | 'less'; value: number; max?: number };
  };
}

/** A missing action leaves the field alone. */
export interface RuleActions {
  payeeName?: string;
  categoryId?: string;
  addTagIds?: string[];
  addNote?: string;
  excludeFromPlan?: boolean;
  excludeFromReports?: boolean;
  reviewed?: boolean;
}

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
