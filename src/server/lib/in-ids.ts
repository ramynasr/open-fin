import { type SQLWrapper, sql } from 'drizzle-orm';

/**
 * Whether a column holds one of these ids. Use it for every list whose length is not fixed: it
 * sends one parameter, where `inArray` sends one per id and fails beyond SQLite's limit.
 */
export const inIds = (column: SQLWrapper, ids: Iterable<string>) =>
  sql`${column} in (select value from json_each(${JSON.stringify([...ids])}))`;
