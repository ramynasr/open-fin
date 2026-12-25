import { createHash } from 'node:crypto';
import { asc } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { overviewLayout } from '../../../db/schema/index.ts';
import type { OverviewLayout, OverviewLayoutUpdate } from '../../../shared/overview.ts';
import { fail } from '../../lib/errors.ts';

export function readLayout(db: Pick<Db, 'select'>): OverviewLayout {
  const cards = db
    .select({ id: overviewLayout.cardId, visible: overviewLayout.visible })
    .from(overviewLayout)
    .orderBy(asc(overviewLayout.position))
    .all();
  // Made from what is stored, so there is no counter to keep: the same arrangement is the same version.
  const version = createHash('sha256').update(JSON.stringify(cards)).digest('base64url');
  return { version, cards };
}

/** Takes the place of the whole layout, so that ids of cards that are gone do not pile up. */
export const saveLayout = (db: Db, { version, cards }: OverviewLayoutUpdate): OverviewLayout =>
  db.transaction((tx) => {
    const stored = readLayout(tx);
    if (stored.version !== version) {
      fail(
        409,
        'The cards were changed in another tab or window, so what you changed here since was not saved',
        { code: 'layout_changed', details: stored },
      );
    }
    tx.delete(overviewLayout).run();
    if (cards.length > 0) {
      tx.insert(overviewLayout)
        .values(cards.map(({ id, visible }, position) => ({ cardId: id, visible, position })))
        .run();
    }
    return readLayout(tx);
  });
