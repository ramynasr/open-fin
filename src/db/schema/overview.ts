import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { flag, position, timestamps } from './columns.ts';

/** The order of the cards, and which are hidden. A card without a row is at its default place. */
export const overviewLayout = sqliteTable('overview_layout', {
  cardId: text().primaryKey(),
  position: position(),
  visible: flag(true),
  ...timestamps(),
});
