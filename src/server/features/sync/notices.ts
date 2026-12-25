import { and, desc, eq, ne } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncRuns } from '../../../db/schema/index.ts';
import { toIsoDate } from '../../../shared/dates.ts';
import { defineKind } from '../../lib/notices.ts';
import { nextHandover } from './handover.ts';
import { DAILY_TRIES } from './run.ts';
import { mappedLinks } from './service.ts';
import { type Connection, readConnections } from './store.ts';

/** These do not pass by themselves: the owner has to sign in, link again or choose an account. */
const needsOwner = new Set(['auth', 'reauth', 'currency']);

/** The kind of notice about bank connections. It is registered in routes.ts. */
export const syncFailure = defineKind({
  id: 'sync_failure',
  name: 'Bank sync failing',
  summary:
    'A bank connection needs you, or did not work several times in a row. You hear it once, until it has worked again.',
  tells: 'each',
  fields: {},
  look: ({ db }) =>
    readConnections(db).flatMap((connection) => {
      const { id, name, lastError } = connection;
      if (lastError === null || mappedLinks(db, id).length === 0) return [];
      const began = beganToFail(db, connection);
      if (!began) return [];
      return [
        {
          ...{ subject: id, period: began.period },
          title: `${name} does not sync`,
          text: [lastError, ' This began on ', { date: toIsoDate(new Date(began.at)) }, '.'],
          link: '/settings/connections',
        },
      ];
    }),
});

/** When the failures of today began, or null as long as they may still pass by themselves. */
function beganToFail(db: Db, connection: Connection): { period: string; at: string } | null {
  const isOver = and(eq(syncRuns.connectionId, connection.id), ne(syncRuns.status, 'running'));
  const runs = db
    .select()
    .from(syncRuns)
    .where(isOver)
    .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
    .all();
  const worked = runs.findIndex(({ status }) => status === 'succeeded');
  const failed = worked < 0 ? runs : runs.slice(0, worked);
  const [latest] = failed;
  const first = failed.at(-1);
  if (!latest || !first) {
    // The sync itself works, but the oldest result that waits cannot be imported.
    const stuck = nextHandover(db, connection.id)?.runId;
    const run = runs.find(({ id }) => id === stuck);
    return run ? { period: run.id, at: run.startedAt } : null;
  }
  const mayPass =
    connection.status !== 'needs_relink' && !latest.errors.some(({ code }) => needsOwner.has(code));
  const tries = failed.filter(({ trigger }) => trigger === 'daily').length;
  return mayPass && tries < DAILY_TRIES ? null : { period: first.id, at: first.startedAt };
}
