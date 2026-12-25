import { and, eq, isNull } from 'drizzle-orm';
import { accounts } from '../../../../db/schema/index.ts';
import { accountBalance } from '../../../lib/ledger.ts';
import { defineKind } from '../../../lib/notices.ts';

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
    db
      .select()
      .from(accounts)
      .where(and(eq(accounts.kind, 'cash'), isNull(accounts.closedAt)))
      .all()
      .filter(({ id }) => settings.accountIds?.includes(id) ?? true)
      .flatMap(({ id, name, currency }) => {
        const balance = accountBalance(db, id, today);
        // Nothing is known about it yet, which is not the same as having nothing.
        if (balance === null) return [];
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
