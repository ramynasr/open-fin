import { asc } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { overviewLayout } from '../../../db/schema/index.ts';
import type { OverviewLayout } from '../../../shared/overview.ts';

export const readLayout = (db: Db): OverviewLayout => ({
  cards: db
    .select({ id: overviewLayout.cardId, visible: overviewLayout.visible })
    .from(overviewLayout)
    .orderBy(asc(overviewLayout.position))
    .all(),
});

/** Takes the place of the whole layout, so that ids of cards that are gone do not pile up. */
export function saveLayout(db: Db, { cards }: OverviewLayout): void {
  db.transaction((tx) => {
    tx.delete(overviewLayout).run();
    if (cards.length === 0) return;
    tx.insert(overviewLayout)
      .values(cards.map(({ id, visible }, position) => ({ cardId: id, visible, position })))
      .run();
  });
}
