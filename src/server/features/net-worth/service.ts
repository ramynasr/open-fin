import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accountBalanceAnchors as anchors } from '../../../db/schema/index.ts';
import { addDays, toIsoDate } from '../../../shared/dates.ts';
import { byCurrency } from '../../../shared/money.ts';
import { buildNetWorth, type NetWorth, type NetWorthRange } from '../../../shared/net-worth.ts';
import { readBalances } from '../../lib/ledger.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { readRows } from '../accounts/service.ts';

/** What the accounts that count held and owed up to a day, from one read of all their balances. */
export function readNetWorth(db: Db, range: NetWorthRange, today: string): NetWorth {
  const rows = readRows(db);
  const balances = readBalances(
    db,
    rows.map(({ id }) => id),
  );
  const openings = new Map(
    db
      .select({ id: anchors.accountId, day: anchors.date })
      .from(anchors)
      .where(eq(anchors.source, 'opening'))
      .all()
      .map(({ id, day }) => [id, day]),
  );
  const accounts = rows.map((row) => {
    const { id, name, type, kind, institution, currency, hidden, closedAt } = row;
    const { since: firstDay = null, on = () => null } = balances.get(id) ?? {};
    // It is stored for the end of the day before the one that the owner entered.
    const isOpening = firstDay !== null && openings.get(id) === firstDay;
    return {
      ...{ id, name, type, kind, institution, currency, hidden, firstDay },
      since: isOpening ? addDays(firstDay, 1) : firstDay,
      counted: !row.excludeFromNetWorth,
      // The time is in UTC. The day is that of the owner, like every other date.
      closedOn: closedAt && toIsoDate(new Date(closedAt)),
      // Without records an account has nothing to count, not even zero.
      on: (day: string) => (firstDay ? on(day) : null),
    };
  });
  const order = byCurrency(readPreferences(db).currency);
  const { asked, currencies } = buildNetWorth(accounts, range, today);
  return { asked, currencies: currencies.toSorted((a, b) => order(a.currency, b.currency)) };
}
