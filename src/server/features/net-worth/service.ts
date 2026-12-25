import type { Db } from '../../../db/client.ts';
import { toIsoDate } from '../../../shared/dates.ts';
import { buildNetWorth, type NetWorth, type NetWorthRange } from '../../../shared/net-worth.ts';
import { readBalances } from '../../lib/ledger.ts';
import { readRows } from '../accounts/service.ts';

/** What the accounts that count held and owed up to a day, from one read of all their balances. */
export function readNetWorth(db: Db, range: NetWorthRange, today: string): NetWorth {
  const rows = readRows(db);
  const balances = readBalances(
    db,
    rows.map(({ id }) => id),
  );
  const accounts = rows.map((row) => {
    const { id, name, type, kind, institution, currency, hidden, closedAt } = row;
    const { since = null, on = () => null } = balances.get(id) ?? {};
    return {
      ...{ id, name, type, kind, institution, currency, hidden, since },
      counted: !row.excludeFromNetWorth,
      // The time is in UTC. The day is that of the owner, like every other date.
      closedOn: closedAt && toIsoDate(new Date(closedAt)),
      // Without records an account has nothing to count, not even zero.
      on: (day: string) => (since ? on(day) : null),
    };
  });
  return buildNetWorth(accounts, range, today);
}
