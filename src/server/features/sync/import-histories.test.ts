import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { configureSync } from './setup.ts';
import { accessUrl, accountSet, fakeBridge, setupToken } from './testing.ts';

const dayMs = 86_400_000;
const hosts = ['bridge.example', 'other.example', 'third.example'];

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
}

/**
 * A bank that adds and posts rows from day to day, reached by one host after another, each with its own
 * memory, and with answers that lack some or all. The owner agrees now and then. In the end the account
 * has each row that was ever sent, once, as the bank has it.
 */
it.each(Array.from({ length: 15 }, (_, index) => index))(
  'history %i ends in the accounts as the bank has it',
  async (seed) => {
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

    const rows: BankRow[] = [];
    const add = (daysAgo: number, pending: boolean) => {
      const cents = -1000 - rows.length;
      rows.push({ id: `R${rows.length}`, day: Date.now() - daysAgo * dayMs, cents, pending });
    };
    for (let count = 0; count < 12; count += 1) add(Math.floor(random() * 80), false);
    const memory = hosts.map(() => [28, 45, 90][Math.floor(random() * 3)] ?? 90);
    const sentOnce = new Set<number>();
    let host = 0;

    for (let day = 0; day < 30; day += 1) {
      const isLast = day === 29;
      vi.setSystemTime(Date.now() + dayMs);
      for (const row of rows) {
        if (!row.pending || !(chance(0.4) || Date.now() - row.day >= 2 * dayMs)) continue;
        Object.assign(row, { pending: false, day: Date.now() });
        if (chance(0.5)) row.id = `N${row.id}`;
      }
      for (let count = Math.floor(random() * 3); count > 0; count -= 1) add(0, chance(0.4));
      if (!isLast && chance(0.12)) {
        host = (host + 1 + Math.floor(random() * 2)) % 3;
        const answers = [accessUrl.replace('bridge.example', hosts[host] ?? '')];
        const set = JSON.stringify(accountSet());
        bridge.answer = () => ({ status: 200, body: answers.shift() ?? set });
        await call('POST', `/connections/${id}/relink`, { credential: setupToken });
        bridge.answer = null;
      }
      const isPartial = !isLast && chance(0.15);
      const isEmpty = !isLast && chance(0.15);
      const from = Date.now() - (memory[host] ?? 90) * dayMs;
      const sent = rows.filter((row) => !isEmpty && row.day >= from && !(isPartial && chance(0.3)));
      bridge.set = accountSet();
      Object.assign(bridge.set.accounts[0] ?? {}, {
        transactions: sent.map((row) => ({
          ...{ id: row.id, amount: (row.cents / 100).toFixed(2), description: 'ROW' },
          posted: row.pending ? 0 : row.day / 1000,
          ...(row.pending && { pending: true, transacted_at: row.day / 1000 }),
        })),
      });
      if (isPartial) {
        bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
      }
      await call('POST', `/connections/${id}/sync`);
      // A first sync asks for no more than this.
      for (const row of sent) if (row.day > Date.now() - 84 * dayMs) sentOnce.add(row.cents);
      if (isLast || chance(0.6)) {
        const { body } = await call('GET', `/links/${link.id}/waiting`);
        const { needsCheck, reading } = body as WaitingRows;
        if (needsCheck) await call('PATCH', `/links/${link.id}`, { checkedFor: reading });
      }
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
      .filter(({ cents }) => sentOnce.has(cents))
      .map(({ cents, pending }) => `${cents} ${pending ? 'pending' : 'cleared'}`);
    const old = (line: string) => !sentOnce.has(Number.parseInt(line, 10));
    expect(imported.filter((line) => !old(line)).sort()).toEqual(atBank.sort());
  },
);
