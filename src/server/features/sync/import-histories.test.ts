import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { SyncConnection, SyncOverview, WaitingRows } from '../../../shared/sync.ts';
import { seeds } from '../../lib/test-mode.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { configureSync } from './setup.ts';
import { simplefin } from './simplefin.ts';
import { accessUrl, accountSet, answerSigns, fakeBridge, setupToken } from './testing.ts';

const dayMs = 86_400_000;
const hosts = ['bridge.example', 'other.example', 'third.example'];
/** One of them writes money out above zero. */
const writesInverted = (host = '') => host === 'other.example';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T17:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

interface BankRow {
  id: string;
  day: number;
  cents: number;
  pending: boolean;
  isSent?: boolean;
}

/**
 * With equal amounts at one shop, purchases differ by their day and id only. While one of those is pending just as
 * the owner moves to another host, it can be added twice (see "Not done yet" in docs/ARCHITECTURE.md), so
 * the histories have the two apart.
 */
const kinds = [
  { name: 'three hosts', count: 15, amounts: null, hostCount: 3, pend: 0.4, syncs: 1 },
  {
    name: 'equal amounts',
    count: 15,
    amounts: [-335, -475, -1000],
    hostCount: 1,
    pend: 0.4,
    syncs: 3,
  },
  {
    name: 'equal amounts, three hosts',
    count: 15,
    amounts: [-335, -475, -1000],
    hostCount: 3,
    pend: 0,
    syncs: 3,
  },
];

/**
 * A bank that adds, posts and cancels rows from day to day, reached by one host after another, each with its own
 * memory, and with answers that lack some or all. The owner agrees now and then. In the end the account
 * has each row that was ever sent, once, as the bank has it.
 */
it.each(kinds.flatMap(({ count, ...kind }) => seeds(count).map((seed) => ({ ...kind, seed }))))(
  '$name: history $seed ends in the accounts as the bank has it',
  async ({ seed, amounts, hostCount, pend, syncs }) => {
    const random = randomFor(`imported ${seed}`);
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
    const add = (daysAgo: number, pending: boolean) => {
      made += 1;
      const cents = amounts?.[Math.floor(random() * amounts.length)] ?? -1000 - made;
      rows.push({ id: `R${made}`, day: Date.now() - daysAgo * dayMs, cents, pending });
    };
    for (let count = 0; count < 12; count += 1) add(Math.floor(random() * 80), false);
    const memory = hosts.map(() => [28, 45, 90][Math.floor(random() * 3)] ?? 90);
    let host = 0;

    for (let day = 0; day < 32; day += 1) {
      // The last answers have all, and nothing new after that is cancelled.
      const isLast = day >= 29;
      vi.setSystemTime(Date.now() + dayMs);
      rows = rows.filter(({ pending }) => isLast || !pending || !chance(0.15));
      for (const row of rows) {
        if (!row.pending || !(chance(0.4) || Date.now() - row.day >= 2 * dayMs)) continue;
        Object.assign(row, { pending: false, day: Date.now() });
        if (chance(0.5)) row.id = `N${row.id}`;
      }
      for (let count = Math.floor(random() * 3); count > 0; count -= 1) add(0, chance(pend));
      if (hostCount > 1 && !isLast && chance(0.12)) {
        host = (host + 1 + Math.floor(random() * 2)) % hostCount;
        const answers = [accessUrl.replace('bridge.example', hosts[host] ?? '')];
        const set = JSON.stringify(accountSet());
        bridge.answer = () => ({ status: 200, body: answers.shift() ?? set });
        await call('POST', `/connections/${id}/relink`, { credential: setupToken });
        bridge.answer = null;
      }
      for (let left = Math.floor(random() * syncs); left >= 0; left -= 1) {
        const isPartial = !isLast && chance(0.15);
        const isEmpty = !isLast && chance(0.15);
        const from = Date.now() - (memory[host] ?? 90) * dayMs;
        const sent = rows.filter(
          (row) => !isEmpty && row.day >= from && !(isPartial && chance(0.3)),
        );
        bridge.set = accountSet();
        Object.assign(bridge.set.accounts[0] ?? {}, {
          transactions: sent.map((row) => ({
            ...{
              id: row.id,
              amount: ((writesInverted(hosts[host]) ? -row.cents : row.cents) / 100).toFixed(2),
              description: 'ROW',
            },
            posted: row.pending ? 0 : row.day / 1000,
            ...(row.pending && { pending: true, transacted_at: row.day / 1000 }),
          })),
        });
        if (isPartial) {
          bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
        }
        await call('POST', `/connections/${id}/sync`);
        // A first sync asks for no more than this.
        const first = Math.floor(Date.now() / dayMs) - simplefin.firstSyncDays;
        for (const row of sent) if (Math.floor(row.day / dayMs) >= first) row.isSent = true;
        if (isLast || chance(0.6)) {
          await answerSigns(call, `/links/${link.id}`, writesInverted);
          const { body } = await call('GET', `/links/${link.id}/waiting`);
          const { needsCheck, reading } = body as WaitingRows;
          if (needsCheck) await call('PATCH', `/links/${link.id}`, { checkedFor: reading });
        }
        if (left > 0 && chance(0.6)) add(0, chance(pend));
      }
    }

    // The owner agrees that those of an earlier host are gone.
    const overview = (await call('GET', '')).body as SyncOverview;
    for (const { id: transactionId } of overview.connections[0]?.links.flatMap(
      ({ vanished }) => vanished,
    ) ?? []) {
      await call('POST', `/links/${link.id}/vanished`, { transactionId, action: 'remove' });
    }
    const { body } = await call('GET', `/links/${link.id}/waiting`);
    expect((body as WaitingRows).rows).toEqual([]);
    const imported = db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, accountId), isNull(transactions.deletedAt)))
      .all()
      .map(({ amount, status }) => `${amount} ${status}`);
    const atBank = rows
      .filter(({ isSent }) => isSent)
      .map(({ cents, pending }) => `${cents} ${pending ? 'pending' : 'cleared'}`);
    expect(imported.sort()).toEqual(atBank.sort());
  },
);
