import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { addDays } from '../../shared/dates.ts';
import { nameKey } from '../../shared/names.ts';
import { accounts, categories, expectedRefunds, payees, transactions } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

/**
 * Money the demo household waits for: one refund that is still to come, one that is overdue, one
 * whose credit has come without being linked, and one that was received.
 */
export function seedRefunds({ db, today }: SeedContext) {
  const tables = { account: accounts, category: categories, payee: payees };
  const idOf = (kind: keyof typeof tables, name: string) => {
    const { id, name: known } = tables[kind];
    const row = db
      .select({ id, name: known })
      .from(tables[kind])
      .all()
      .find((each) => nameKey(each.name) === nameKey(name));
    if (!row) throw new Error(`The demo data has no ${kind} called ${name}`);
    return row.id;
  };
  const accountId = idOf('account', 'Travel Card');
  const categoryId = idOf('category', 'Clothes and shoes');
  const [fitting, received] = db
    .select()
    .from(transactions)
    .where(
      and(
        ...[eq(transactions.accountId, accountId), eq(transactions.categoryId, categoryId)],
        ...[gt(transactions.amount, 0), isNull(transactions.parentId)],
      ),
    )
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(2)
    .all();
  if (!fitting || !received) throw new Error('The demo data has too few refunds');

  const like = ({ payeeId, amount, date }: typeof fitting) => ({
    ...{ payeeId, accountId, categoryId, amount, expectedDate: addDays(date, 5) },
  });
  db.insert(expectedRefunds)
    .values([
      {
        payeeId: idOf('payee', 'Sensible Walrus Insurance'),
        accountId: idOf('account', 'Everyday Chequing'),
        categoryId: idOf('category', 'Car insurance'),
        amount: 4_600,
        expectedDate: addDays(today, 9),
        notes: 'For the weeks the car was in the garage',
      },
      {
        payeeId: idOf('payee', 'Copper Parsnip Electronics'),
        accountId,
        categoryId: idOf('category', 'Gadgets'),
        amount: 12_900,
        expectedDate: addDays(today, -8),
        notes: 'Returned the headphones',
      },
      like(fitting),
      { ...like(received), transactionId: received.id },
    ])
    .run();
}
