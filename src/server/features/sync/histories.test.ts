import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { importBatches } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { toIsoDate } from '../../../shared/dates.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { finishHandover, nextHandover } from './handover.ts';
import { configureSync } from './setup.ts';
import { accountSet, fakeBridge, setupToken, syncOnly, updateOnly } from './testing.ts';

const dayMs = 86_400_000;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T17:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

interface BankRow {
  id: string;
  /** Noon of its day, in milliseconds. */
  day: number;
  cents: number;
  pending: boolean;
}

/**
 * A bank that adds, posts, corrects and deletes rows from day to day, now and then with an answer that
 * lacks some, and an owner who imports now and then. In the end no row of the bank may be missing or
 * outdated, and none may wait that the bank does not have.
 */
it.each(Array.from({ length: 15 }, (_, index) => index))(
  'history %i ends as the bank has it',
  async (seed) => {
    const random = randomFor(`history ${seed}`);
    const chance = (part: number) => random() < part;
    const { db, app } = testApp();
    const call = requester(app, '/api/sync');
    const bridge = fakeBridge();
    configureSync({ http: bridge.http });
    const { id: accountId } = addAccount(db);
    const token = { provider: 'simplefin', credential: setupToken };
    const { id, links } = (await call('POST', '/connections', token)).body as SyncConnection;
    const link = links.find(({ name }) => name.startsWith('Chequing')) ?? expect.fail();
    await call('PUT', `/links/${link.id}/mapping`, { to: 'account', accountId });

    let rows: BankRow[] = [];
    let made = 0;
    /** What the import has by the id at the bank. */
    const imported = new Map<string, string>();
    const formOf = (row: { date: string; amount: number; pending: boolean }) =>
      `${row.date} ${row.amount} ${row.pending}`;
    const bankForm = ({ day, cents, pending }: BankRow) =>
      formOf({ date: toIsoDate(new Date(day)), amount: cents, pending });
    const add = (daysAgo: number, pending: boolean) => {
      made += 1;
      const cents = -1 - Math.floor(random() * 9000);
      rows.push({ id: `R${made}`, day: Date.now() - daysAgo * dayMs, cents, pending });
    };
    for (let count = 0; count < 15; count += 1) add(Math.floor(random() * 80), false);

    let gone = 0;
    for (let day = 0; day < 25; day += 1) {
      vi.setSystemTime(Date.now() + dayMs);
      rows = rows.flatMap((row) => {
        if (row.pending && chance(0.4)) {
          gone += 1;
          made += 1;
          if (chance(0.2)) return [];
          const id = chance(0.5) ? row.id : `R${made}`;
          return [{ ...row, id, pending: false, day: Date.now() }];
        }
        // Corrections of the last days only: older ones are not asked for again.
        const isLate = Date.now() - row.day < 4 * dayMs;
        return [isLate && chance(0.05) ? { ...row, cents: row.cents - 1 } : row];
      });
      for (let count = Math.floor(random() * 3); count > 0; count -= 1) add(0, chance(0.6));
      const isPartial = day < 24 && chance(0.25);
      bridge.set = accountSet();
      const [account] = bridge.set.accounts;
      const sent = rows.filter(() => !isPartial || chance(0.7));
      Object.assign(account ?? {}, {
        transactions: sent.map((row) => ({
          ...{ id: row.id, amount: (row.cents / 100).toFixed(2), description: 'ROW' },
          posted: row.pending ? 0 : row.day / 1000,
          ...(row.pending && { pending: true, transacted_at: row.day / 1000 }),
        })),
      });
      if (isPartial) {
        bridge.set.errlist = [
          { code: 'act.failed', msg: 'Failed', conn_id: 'C1', account_id: 'A1' },
        ];
      }
      await syncOnly(db, id);
      updateOnly(db, link.id, { amounts: { host: 'bridge.example', isInverted: false } });
      const { needsCheck, reading } = (await call('GET', `/links/${link.id}/waiting`))
        .body as WaitingRows;
      if (needsCheck) updateOnly(db, link.id, { checkedFor: reading });
      const handover = chance(0.15) ? nextHandover(db, id) : null;
      if (handover) {
        const values = { source: 'sync', status: 'preview' } as const;
        finishHandover(
          db,
          id,
          handover,
          db.insert(importBatches).values(values).returning().get().id,
        );
        for (const row of handover.parsed.rows) {
          imported.set(row.externalId.split('/').at(-1) ?? '', formOf(row));
        }
      }
    }
    expect(gone).toBeGreaterThan(0);

    const waiting = ((await call('GET', `/links/${link.id}/waiting`)).body as WaitingRows).rows;
    const waits = new Map(
      waiting.map((row) => [row.externalId.split('/').at(-1) ?? '', formOf(row)]),
    );
    expect(waits.size, 'each once').toBe(waiting.length);
    const known = new Map([...imported, ...waits]);
    for (const row of rows) expect(known.get(row.id), row.id).toBe(bankForm(row));
    const extra = waiting.filter(
      (row) => !rows.some(({ id }) => row.externalId.endsWith(`/${id}`)),
    );
    expect(extra).toEqual([]);
  },
);
