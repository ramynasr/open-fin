import { sql } from 'drizzle-orm';
import { sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { colour, id, timestamps } from './columns.ts';

export const tags = sqliteTable(
  'tags',
  {
    id: id(),
    name: text().notNull(),
    colour: colour(),
    ...timestamps(),
  },
  // SQLite's lower() only knows A to Z, so "Été" and "été" are still two names.
  () => [uniqueIndex('tags_name').on(sql`lower(name)`)],
);
