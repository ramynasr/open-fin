import { expect, it } from 'vitest';
import {
  expectedRefunds,
  notificationRules,
  recurringSeries,
  rules,
  savedFilters,
  tags,
} from '../../db/schema/index.ts';
import { refuseTakenName } from './names.ts';
import { addAccount, addCategory, addPayee, addTag, createTestDb } from './testing.ts';
import { readUsage } from './usage.ts';

it('counts the records that refer to a category, a payee or a tag', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [categoryId, payeeId] = [addCategory(db, 'Food').id, addPayee(db, 'Grocer').id];
  const tagId = addTag(db, 'Trip').id;
  const both = { accountId, categoryId, payeeId, amount: -1 };
  db.insert(recurringSeries)
    .values({
      ...both,
      name: 'S',
      kind: 'bill',
      schedule: { every: 'once' },
      startDate: '2026-01-01',
    })
    .run();
  db.insert(expectedRefunds)
    .values({ ...both, expectedDate: '2026-02-01' })
    .run();
  const actions = { categoryId, payeeName: 'GROCER', addTagIds: [tagId] };
  db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
  db.insert(savedFilters)
    .values({ name: 'F', filter: { payeeIds: [payeeId], tagIds: [tagId] } })
    .run();
  db.insert(notificationRules)
    .values({ kind: 'large_expense', settings: { categoryIds: [categoryId] } })
    .run();

  const used = (kind: 'category' | 'payee' | 'tag', id: string) =>
    Object.fromEntries(Object.entries(readUsage(db, kind, id)).filter(([, count]) => count > 0));
  expect(used('category', categoryId)).toEqual({
    rules: 1,
    recurring: 1,
    refunds: 1,
    notifications: 1,
  });
  expect(used('payee', payeeId)).toEqual({ rules: 1, recurring: 1, refunds: 1, savedFilters: 1 });
  expect(used('tag', tagId)).toEqual({ rules: 1, savedFilters: 1 });
});

it('takes names for the same that differ only by case, accents or space around them', () => {
  const db = createTestDb();
  const summer = addTag(db, 'Été');
  for (const name of ['été', ' ETE ', 'E\u0301te\u0301']) {
    expect(() => refuseTakenName(db, tags, name)).toThrow('“Été” already exists');
  }
  expect(() => refuseTakenName(db, tags, 'Étés')).not.toThrow();
  expect(() => refuseTakenName(db, tags, 'ETE', { self: summer })).not.toThrow();
});
