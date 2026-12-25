import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { colour, id, timestamps } from './columns.ts';

export const tags = sqliteTable('tags', {
  id: id(),
  name: text().notNull().unique(),
  colour: colour(),
  ...timestamps(),
});
