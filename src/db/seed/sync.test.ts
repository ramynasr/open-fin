import { expect, it } from 'vitest';
import { nextHandover } from '../../server/features/sync/handover.ts';
import { readOverview, readWaiting } from '../../server/features/sync/service.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { seedBase } from './base.ts';
import { randomFor } from './index.ts';
import { seedSync } from './sync.ts';

it('leaves its rows for the owner to check, so that the daily work imports none of them', () => {
  const db = createTestDb();
  const today = '2026-03-10';
  seedBase({ db, today, random: randomFor('base') });
  seedSync({ db, today, random: randomFor('sync') });
  const [connection] = readOverview(db).connections;
  const links = connection?.links.filter(({ account }) => account) ?? [];
  expect(links.map(({ account, needsCheck }) => [account?.name, needsCheck])).toEqual([
    ['Everyday Chequing', true],
    ['US Dollar Account', true],
  ]);
  for (const { id } of links) expect(readWaiting(db, id).rows.length).toBeGreaterThan(0);
  expect(connection?.runs.map(({ status }) => status)).toEqual(['succeeded', 'failed']);
  expect(nextHandover(db, connection?.id ?? '')).toBeNull();
});
