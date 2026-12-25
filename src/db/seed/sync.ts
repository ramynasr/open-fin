import { eq } from 'drizzle-orm';
import { mockAccounts } from '../../server/features/sync/mock.ts';
import { fullId } from '../../server/features/sync/service.ts';
import { addDays } from '../../shared/dates.ts';
import { accounts, syncAccountLinks, syncConnections, syncRuns } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

/**
 * A connection to a bank that does not exist: two accounts to check, two not mapped. None is checked,
 * because the daily work would then import its rows, next to the transactions that the demo data has.
 */
export function seedSync({ db, today }: SeedContext) {
  const accountId = (name: string) =>
    db.select().from(accounts).where(eq(accounts.name, name)).get()?.id;
  const goesTo: Record<string, string | undefined> = {
    'loon/chequing': accountId('Everyday Chequing'),
    'loon/dollars': accountId('US Dollar Account'),
  };
  const syncedAt = (daysAgo: number) => `${addDays(today, -daysAgo)}T15:20:00.000Z`;
  const since = addDays(today, -21);

  const connection = db
    .insert(syncConnections)
    .values({
      provider: 'mock',
      name: 'demo-bank.example',
      secret: 'mock-secret:demo:seed',
      lastSyncedAt: syncedAt(1),
    })
    .returning()
    .get();
  const links = mockAccounts(since, addDays(today, -1)).map(({ balance, rows, ...remote }) => {
    const to = goesTo[remote.remoteId];
    const link = db
      .insert(syncAccountLinks)
      .values({
        connectionId: connection.id,
        remoteId: remote.remoteId,
        remoteName: remote.name,
        institution: remote.institution,
        currency: remote.currency,
        accountId: to,
        lastSyncedAt: to && syncedAt(1),
      })
      .returning()
      .get();
    return { link, balance, rows };
  });

  const run = { connectionId: connection.id, trigger: 'daily', requests: 1 } as const;
  const message =
    'Your provider could not be reached. Check the internet connection, then try again.';
  db.insert(syncRuns)
    .values({
      ...{ ...run, status: 'failed', startedAt: syncedAt(2), finishedAt: syncedAt(2) },
      errors: [{ code: 'unreachable', message }],
    })
    .run();
  const { id: runId } = db
    .insert(syncRuns)
    .values({ ...run, status: 'succeeded', startedAt: syncedAt(1), finishedAt: syncedAt(1) })
    .returning()
    .get();

  const mapped = links.filter(({ link }) => link.accountId !== null);
  const state = {
    requests: [],
    checked: {},
    sentFrom: Object.fromEntries(mapped.map(({ link }) => [link.id, since])),
    waiting: [
      {
        runId,
        accounts: mapped.map(({ link, balance, rows }) => {
          const period = { since, until: addDays(today, -1) };
          return {
            ...{
              linkId: link.id,
              host: connection.name,
              currency: link.currency,
              ...period,
              balance,
            },
            rows: rows.map((row) => ({
              ...row,
              externalId: fullId(connection.name, link.remoteId, row.externalId),
            })),
          };
        }),
      },
    ],
  };
  db.update(syncConnections).set({ state }).where(eq(syncConnections.id, connection.id)).run();
}
