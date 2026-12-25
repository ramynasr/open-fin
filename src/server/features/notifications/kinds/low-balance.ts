import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../../db/client.ts';
import { accounts } from '../../../../db/schema/index.ts';
import { accountBalance } from '../../../lib/ledger.ts';
import { defineKind } from '../../../lib/notices.ts';

/** The accounts that the owner watches. Nothing is known about one without a balance. */
export const watchedAccounts = (db: Db, chosen: string[] | null, today: string) =>
  db
    .select()
    .from(accounts)
    .where(and(eq(accounts.kind, 'cash'), isNull(accounts.closedAt)))
    .all()
    .filter(({ id }) => chosen?.includes(id) ?? true)
    .flatMap(({ id, name, currency }) => {
      const balance = accountBalance(db, id, today);
      // That is not the same as having nothing.
      return balance === null ? [] : [{ id, name, currency, balance }];
    });

export const lowBalance = defineKind({
  id: 'low_balance',
  name: 'Low balance',
  summary: 'An account goes below an amount. You hear it again only after it has been back above.',
  tells: 'change',
  fields: {
    amounts: { type: 'amounts', label: 'Below this amount', default: { CAD: 100_00, USD: 100_00 } },
    accountIds: { type: 'accounts', label: 'Accounts', default: null },
  },
  look: ({ db, today, settings }) =>
    watchedAccounts(db, settings.accountIds, today).map(({ id, name, currency, balance }) => {
      const limit = settings.amounts[currency];
      return {
        subject: id,
        holds: balance < limit,
        title: `Low balance: ${name}`,
        text: [
          { amount: balance, currency },
          ' on ',
          { date: today },
          ', which is below ',
          { amount: limit, currency },
        ],
        link: `/accounts/${id}`,
      };
    }),
});
