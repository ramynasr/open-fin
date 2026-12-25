import { sqliteTable, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { colour, id, nameColumns, timestamps } from './columns.ts';

export const tags = sqliteTable(
  'tags',
  {
    id: id(),
    ...nameColumns(),
    colour: colour(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('tags_name').on(t.nameKey)],
);
