import type { Db } from '../../db/client.ts';
import {
  accountBalanceAnchors,
  accounts,
  attachments,
  categories,
  payees,
  tags,
  transactions,
  transactionTags,
  transfers,
} from '../../db/schema/index.ts';
import { randomFor } from '../../db/seed/index.ts';
import { addDays } from '../../shared/dates.ts';
import { named } from '../../shared/names.ts';

/** The day the made-up records begin, and how many days they cover: three and a half years. */
export const firstDay = '2023-01-01';
const days = 1277;

/**
 * Fills a database with made-up records that hold every case the ledger tells apart: accounts in two
 * currencies and accounts left out of the plan or the reports, splits, exclusions on a transaction, on
 * the split and on a part, rows and parts in the bin, tags on both, files, transfers and what is pending.
 * The same `size` always gives the same records with the same ids.
 *
 * The rows go in as they are, not through `createTransactions`, so that a part can hold other values than
 * its split in the columns that only the split decides.
 */
export function fillLedger(db: Db, size: number) {
  const random = randomFor('ledger');
  const chance = (share: number) => random() < share;
  const below = (limit: number) => Math.floor(random() * limit);
  const pick = <T>(items: readonly T[]) => items[below(items.length)] as T;
  // Not in the order of the dates, as with records that were imported later.
  const newId = (kind: string, nth: number) =>
    `${kind}-${String(below(1_000_000)).padStart(6, '0')}-${nth}`;

  const account = (id: string, values: Partial<typeof accounts.$inferInsert> = {}) => ({
    ...{ id, name: id, type: 'chequing' as const, ...values },
  });
  db.insert(accounts)
    .values([
      ...[account('everyday'), account('savings'), account('card', { type: 'credit_card' })],
      account('dollars', { currency: 'USD' }),
      account('shared', { excludeFromReports: true }),
      account('side', { excludeFromPlan: true }),
    ])
    .run();
  const accountIds = ['everyday', 'everyday', 'card', 'savings', 'dollars', 'shared', 'side'];

  const category = (id: string, kind: 'income' | 'expense' | 'transfer', parentId?: string) => ({
    ...{ id, kind, parentId, ...named(id) },
  });
  db.insert(categories)
    .values([
      ...[category('food', 'expense'), category('home', 'expense'), category('pay', 'income')],
      ...[category('moves', 'transfer'), category('groceries', 'expense', 'food')],
      ...[category('eating-out', 'expense', 'food'), category('coffee', 'expense', 'eating-out')],
      category('bonus', 'income', 'pay'),
    ])
    .run();
  const spending = ['food', 'home', 'groceries', 'groceries', 'eating-out', 'coffee', null];

  const payeeIds = Array.from({ length: 40 }, (_, nth) => `payee-${nth}`);
  const nameOf = (nth: number) => (nth % 5 === 0 ? `Épicerie ${nth}` : `Shop ${nth}`);
  db.insert(payees)
    .values(payeeIds.map((id, nth) => ({ id, ...named(nameOf(nth)) })))
    .run();
  const tagIds = ['trip', 'work', 'gift'];
  db.insert(tags)
    .values(tagIds.map((id) => ({ id, ...named(id) })))
    .run();

  type Row = typeof transactions.$inferInsert & { id: string };
  const rows: Row[] = [];
  const parts: Row[] = [];
  const rowTags: (typeof transactionTags.$inferInsert)[] = [];
  const files: (typeof attachments.$inferInsert)[] = [];
  const links: (typeof transfers.$inferInsert)[] = [];
  const deletedAt = '2026-06-01T00:00:00.000Z';
  const tag = (transactionId: string) => {
    for (const tagId of tagIds) if (chance(0.4)) rowTags.push({ transactionId, tagId });
  };
  /** What a line has of its own, whether it is a part or not. */
  const own = () => ({
    notes: chance(0.05) ? pick(['Café with Robin', 'Ask about the receipt']) : null,
    excludeFromPlan: chance(0.03),
    excludeFromReports: chance(0.03),
    planSection: chance(0.03) ? pick(['income', 'bill'] as const) : null,
    deletedAt: chance(0.04) ? deletedAt : null,
  });
  const ofWhole = () => ({
    payeeId: chance(0.9) ? pick(payeeIds) : null,
    originalDescription: chance(0.8) ? `POS ${below(500)} ÉPICERIE` : null,
    status: chance(0.02) ? ('pending' as const) : ('cleared' as const),
    reviewed: chance(0.7),
    flag: chance(0.03) ? pick(['red', 'orange'] as const) : null,
  });

  for (let nth = 0; nth < size; nth++) {
    const isIncome = chance(0.08);
    const row = {
      id: newId('row', nth),
      accountId: pick(accountIds),
      date: addDays(firstDay, below(days)),
      // Few different amounts, so that several rows are equal in the order by amount. Zero is one.
      amount: (isIncome ? 1000 : -100) * below(120),
      categoryId: isIncome ? pick(['pay', 'bonus', null]) : pick(spending),
      ...own(),
      ...ofWhole(),
    };
    rows.push(row);
    if (chance(0.1)) tag(row.id);
    if (chance(0.03)) {
      const file = { transactionId: row.id, fileName: 'receipt.pdf', mimeType: 'application/pdf' };
      files.push({ ...file, size: 1, storageKey: row.id });
    }
    if (chance(0.03)) {
      const other = { ...row, ...own(), ...ofWhole(), id: newId('other', nth), deletedAt: null };
      Object.assign(row, { amount: -Math.abs(row.amount), categoryId: 'moves', deletedAt: null });
      rows.push({ ...other, accountId: 'savings', amount: -row.amount, categoryId: 'moves' });
      links.push({ id: `link-${nth}`, outTransactionId: row.id, inTransactionId: other.id });
    } else if (chance(0.12)) {
      row.categoryId = null;
      const count = 2 + below(3);
      const isGone = chance(0.1);
      let left = row.amount;
      for (let index = 0; index < count; index++) {
        const id = newId('part', nth * 10 + index);
        const amount = index === count - 1 ? left : below(100) * 50 - 3000;
        left -= amount;
        parts.push({
          ...{ id, parentId: row.id, accountId: 'everyday', date: firstDay, amount },
          ...{ categoryId: pick([...spending, 'moves']), ...own(), ...ofWhole() },
          ...(isGone && { deletedAt }),
        });
        if (chance(0.2)) tag(id);
      }
    }
  }

  const add = <T>(items: T[], insert: (group: T[]) => { run: () => unknown }) => {
    for (let start = 0; start < items.length; start += 500) {
      insert(items.slice(start, start + 500)).run();
    }
  };
  db.transaction((tx) => {
    // Between the others, as when a transaction is split after later ones have come in.
    add(rows.slice(0, size / 2), (group) => tx.insert(transactions).values(group));
    const early = new Set(rows.slice(0, size / 2).map(({ id }) => id));
    const isEarly = ({ parentId }: Row) => !!parentId && early.has(parentId);
    add(parts.filter(isEarly), (group) => tx.insert(transactions).values(group));
    add(rows.slice(size / 2), (group) => tx.insert(transactions).values(group));
    add(
      parts.filter((part) => !isEarly(part)),
      (group) => tx.insert(transactions).values(group),
    );
    add(rowTags, (group) => tx.insert(transactionTags).values(group));
    add(files, (group) => tx.insert(attachments).values(group));
    add(links, (group) => tx.insert(transfers).values(group));
    const anchor = { id: 'anchor', accountId: 'everyday', date: '2024-03-31', balance: 250_000 };
    tx.insert(accountBalanceAnchors)
      .values({ ...anchor, includesPending: false, source: 'import' })
      .run();
  });
}
