import { type AnySQLiteColumn, index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { colour, flag, id, position, timestamps } from './columns.ts';

export const categoryKinds = ['income', 'expense', 'transfer'] as const;
export type CategoryKind = (typeof categoryKinds)[number];

/** Uncategorised is not a row here: it is a transaction whose `categoryId` is null. */
export const categories = sqliteTable(
  'categories',
  {
    id: id(),
    parentId: text().references((): AnySQLiteColumn => categories.id),
    name: text().notNull(),
    /** Children carry their root's kind. The ledger always reads the root's. */
    kind: text({ enum: categoryKinds }).notNull(),
    /** Null inherits the parent's. */
    colour: colour(),
    /** A lucide icon name. */
    icon: text(),
    hidden: flag(false),
    /** Set on categories the app itself relies on, which cannot be deleted. */
    systemKey: text({ enum: ['transfer', 'card_payment', 'balance_adjustment'] }).unique(),
    sortOrder: position(),
    ...timestamps(),
  },
  (t) => [index('categories_parent').on(t.parentId)],
);
