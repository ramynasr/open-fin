import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { flag, position, timestamps } from './columns.ts';

/** One row per card the owner moved or hid. Cards without a row keep their default place. */
export const overviewLayout = sqliteTable('overview_layout', {
  cardId: text().primaryKey(),
  position: position(),
  visible: flag(true),
  ...timestamps(),
});
