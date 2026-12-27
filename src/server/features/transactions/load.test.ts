import { expect, it, onTestFinished } from 'vitest';
import { closeDatabase } from '../../../db/client.ts';
import { stress } from '../../lib/test-mode.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { createTransactions } from '../../lib/transactions.ts';

// Four requests at a time, in-process against a private database. Never target a running server.
it('keeps account pages and totals separate during overlapping reads', async () => {
  const { app, db } = testApp();
  onTestFinished(() => closeDatabase(db));
  const call = requester(app, '/api/transactions');
  const count = stress ? 1000 : 25;
  const accounts = [-100, 200].map((amount) => {
    const { id } = addAccount(db, { name: `Account ${amount}` });
    const rows = Array.from({ length: count }, () => ({
      accountId: id,
      date: '2026-03-10',
      amount,
    }));
    createTransactions(db, rows, 'import');
    return { id, amount };
  });
  const rounds = stress ? 25 : 1;
  for (let round = 0; round < rounds; round++) {
    const limit = 10 + (round % 10);
    await Promise.all(
      accounts.map(async ({ id, amount }) => {
        const [page, totals] = await Promise.all([
          call('GET', `?account=${id}&limit=${limit}`),
          call('GET', `/totals?account=${id}`),
        ]);
        expect(page.status).toBe(200);
        expect(page.body.items).toHaveLength(limit);
        for (const row of page.body.items) expect(row).toMatchObject({ accountId: id, amount });
        expect(totals).toMatchObject({
          status: 200,
          body: { count, currencies: [{ count, net: count * amount }] },
        });
      }),
    );
  }
});
