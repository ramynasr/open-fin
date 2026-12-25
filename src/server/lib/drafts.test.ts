import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Database } from '../../db/client.ts';
import { transactions, transactionTags } from '../../db/schema/index.ts';
import { fillFromRules } from './drafts.ts';
import type { DraftTransaction } from './hooks.ts';
import { addAccount, addCategory, addTag, addTransaction, createTestDb } from './testing.ts';
import { updateTransactions } from './transactions.ts';

let db: Database;
let [accountId, food, fun, moves, trip] = ['', '', '', '', ''];
beforeEach(() => {
  db = createTestDb();
  accountId = addAccount(db).id;
  food = addCategory(db, 'Food').id;
  fun = addCategory(db, 'Fun').id;
  moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  trip = addTag(db, 'Trip').id;
});

const draft = (values: Partial<DraftTransaction> = {}): DraftTransaction => ({
  ...{ accountId, date: '2026-03-10', amount: -450, status: 'cleared', tagIds: [trip] },
  ...{ originalDescription: 'BAKERY 12', payeeName: 'Bakery', ruleIds: ['a', 'b'] },
  ...{ categoryId: food, categorySource: 'rule', reviewed: true, ...values },
});
const pending = (values: object = {}) =>
  addTransaction(db, { accountId, amount: -450, status: 'pending', ...values }).id;
const read = (id: string) => ({
  ...db.select().from(transactions).where(eq(transactions.id, id)).get(),
  tagIds: db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map(({ tagId }) => tagId),
});

it('gives a transaction that is there what the rules decided, as a rule', () => {
  const id = pending();
  expect(fillFromRules(db, id, draft())).toEqual(['a', 'b']);
  expect(read(id)).toMatchObject({
    ...{ categoryId: food, categorySource: 'rule', reviewed: true, tagIds: [trip] },
    ...{ manualFields: [], status: 'pending' },
  });
  expect(fillFromRules(db, id, draft()), 'nothing is left to count').toEqual([]);
});

it('fills in a category but never replaces one, and leaves the owner’s work alone', () => {
  const [filed, byHand] = [pending({ categoryId: fun }), pending()];
  updateTransactions(db, [byHand], { tagIds: [trip], reviewed: true }, 'manual');
  updateTransactions(db, [byHand], { tagIds: [], reviewed: false }, 'manual');
  fillFromRules(db, filed, draft());
  expect(read(filed)).toMatchObject({ categoryId: fun, tagIds: [trip] });
  fillFromRules(db, byHand, draft());
  expect(read(byHand)).toMatchObject({ categoryId: food, tagIds: [], reviewed: false });
});

it('leaves to the import what the file said, and lets a named exclusion win', () => {
  const [fromFile, moved] = [pending(), pending()];
  fillFromRules(db, fromFile, draft({ categorySource: 'import' }));
  expect(read(fromFile)).toMatchObject({ categoryId: null, reviewed: true });
  expect(fillFromRules(db, pending(), draft({ ruleIds: [] }))).toEqual([]);
  fillFromRules(db, moved, draft({ categoryId: moves, excludeFromPlan: false }));
  expect(read(moved)).toMatchObject({
    ...{ categoryId: moves, excludeFromPlan: false, excludeFromReports: true },
    derivedExclusions: ['excludeFromReports'],
  });
});
