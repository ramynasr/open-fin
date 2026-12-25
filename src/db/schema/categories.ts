import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { categoryKinds } from '../../shared/lists.ts';
import { colour, flag, id, nameColumns, position, timestamps } from './columns.ts';

/** Uncategorised is not a row here: it is a transaction whose `categoryId` is null. */
export const categories = sqliteTable(
  'categories',
  {
    id: id(),
    parentId: text().references((): AnySQLiteColumn => categories.id),
    ...nameColumns(),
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
  (t) => [
    uniqueIndex('categories_name').on(t.parentId, t.nameKey),
    // Nulls never equal each other, so the index above does not cover the top level.
    uniqueIndex('categories_root_name').on(t.nameKey).where(sql`parent_id is null`),
  ],
);
