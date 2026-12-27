import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import {
  categories,
  importBatches,
  payeeAliases,
  payees,
  rules,
  savedFilters,
  tags,
  transactions,
} from '../../../db/schema/index.ts';
import { addAccount, addCategory, statementsDuring, testApp } from '../../lib/testing.ts';
import { createTransaction, updateTransactions } from '../../lib/transactions.ts';
import type { BatchChanges } from './commit.ts';
import { importCalls, simpleMapping } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
function start() {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
}
beforeEach(start);
const { upload, commit, undo, setUp } = importCalls(() => ({ app, accountId }));

/** Names without digits, which an import would leave out of a payee. */
const word = (index: number) =>
  [...String(index).padStart(4, '0')].map((digit) => 'bcdfghjklm'[Number(digit)]).join('a');
const mapping = simpleMapping({ category: 3, tags: 4 });

/** Imports so many rows: each its own payee and tag, and a group for every five. */
async function importRows(count: number) {
  const lines = Array.from({ length: count }, (_, at) => {
    const day = `2026-0${1 + (at % 3)}-${String(1 + (at % 28)).padStart(2, '0')}`;
    const path = `Group ${word(Math.floor(at / 5))} > Kid ${word(at)}`;
    return `${day},Shop ${word(at)},-${at + 1}.00,${path},Tag ${word(at)}`;
  });
  const { id } = await upload(`Date,Description,Amount,Category,Tags\n${lines.join('\n')}\n`);
  const { categories: paths } = await setUp(id, { mapping });
  const create = paths.map(({ path }) => ({ path, categoryId: null, create: true }));
  await setUp(id, { categories: create });
  await commit(id);
  return id;
}

const named = (table: typeof payees | typeof categories | typeof tags) =>
  db
    .select({ name: table.name })
    .from(table)
    .all()
    .map(({ name }) => name)
    .sort();
const find = (table: typeof payees | typeof categories | typeof tags, name: string) =>
  db.select().from(table).where(eq(table.name, name)).get() ?? expect.fail(`No ${name}`);
const counts = (own: Database) => [payees, categories, tags].map((table) => own.$count(table));

describe('undoing an import that added many payees, categories and tags', () => {
  it('asks no more of the database for many than for a few', async () => {
    const asked: number[] = [];
    for (const count of [20, 300]) {
      start();
      const id = await importRows(count);
      const made = await Promise.all(counts(db));
      expect(made).toEqual([count, count + count / 5, count]);
      asked.push(await statementsDuring(db, () => undo(id)));
      expect(await Promise.all(counts(db))).toEqual([0, 0, 0]);
    }
    expect(asked[1]).toBe(asked[0]);
  });

  it('leaves those that are used or were worked on, and all that they are under', async () => {
    const id = await importRows(35);
    const own = { accountId, date: '2026-03-04', amount: -100 };
    const inBin = createTransaction(
      db,
      {
        ...own,
        payeeId: find(payees, `Shop ${word(0)}`).id,
        categoryId: find(categories, `Kid ${word(0)}`).id,
        tagIds: [find(tags, `Tag ${word(0)}`).id],
      },
      'manual',
    );
    updateTransactions(db, [inBin.id], { deletedAt: '2026-04-01T00:00:00Z' }, 'manual');
    const actions = {
      payeeName: `SHOP ${word(1)}`,
      categoryId: find(categories, `Group ${word(1)}`).id,
      addTagIds: [find(tags, `Tag ${word(1)}`).id],
    };
    db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
    const filter = {
      payeeIds: [find(payees, `Shop ${word(2)}`).id],
      categoryIds: [find(categories, `Kid ${word(12)}`).id],
      tagIds: [find(tags, `Tag ${word(2)}`).id],
    };
    db.insert(savedFilters).values({ name: 'F', filter }).run();
    // Under one that the import added.
    addCategory(db, 'Mine', { parentId: find(categories, `Kid ${word(17)}`).id });
    db.insert(payeeAliases)
      .values({ payeeId: find(payees, `Shop ${word(3)}`).id, match: 'exact', pattern: 'other' })
      .run();
    db.update(payees)
      .set({ defaultCategoryId: find(categories, `Kid ${word(22)}`).id, updatedAt: '2026-05-01' })
      .where(eq(payees.name, `Shop ${word(4)}`))
      .run();
    // Nothing uses it, but the owner has worked on it. The one that it is under is as it was added.
    db.update(categories)
      .set({ colour: 'blue', updatedAt: '2026-05-01' })
      .where(eq(categories.name, `Kid ${word(27)}`))
      .run();

    await undo(id);
    expect(named(payees)).toEqual([0, 1, 2, 3, 4].map((at) => `Shop ${word(at)}`).sort());
    expect(named(categories)).toEqual(
      [
        ...[0, 1, 2, 3, 4, 5].map((at) => `Group ${word(at)}`),
        ...[0, 12, 17, 22, 27].map((at) => `Kid ${word(at)}`),
        'Mine',
      ].sort(),
    );
    expect(named(tags)).toEqual([0, 1, 2].map((at) => `Tag ${word(at)}`).sort());
    expect(db.select().from(transactions).all()).toMatchObject([{ id: inBin.id }]);
  });

  it('takes along what an import undone before had left for it', async () => {
    const first = await importRows(20);
    // The same payees, categories and tags, on other days.
    const { id } = await upload(
      `Date,Description,Amount,Category,Tags\n${Array.from(
        { length: 10 },
        (_, at) =>
          `2026-06-${10 + at},Shop ${word(at)},-900.00,Group ${word(Math.floor(at / 5))} > Kid ${word(at)},Tag ${word(at)}`,
      ).join('\n')}\n`,
    );
    await setUp(id, { mapping });
    await commit(id);
    await undo(first);
    expect(await Promise.all(counts(db))).toEqual([10, 12, 10]);
    await undo(id);
    expect(await Promise.all(counts(db))).toEqual([0, 0, 0]);
  });

  it('leaves a record that took the place of one of its own', async () => {
    const id = await importRows(5);
    const mine = db
      .insert(payees)
      .values({ name: 'Mine', nameKey: 'mine', createdAt: '2020-01-01', updatedAt: '2020-01-01' })
      .returning()
      .get();
    const { changes } = db.select().from(importBatches).get() ?? expect.fail();
    const { created } = changes as BatchChanges;
    const next = { ...created, payees: [mine.id, ...created.payees] };
    db.update(importBatches)
      .set({ changes: { ...(changes as BatchChanges), created: next } })
      .where(inArray(importBatches.id, [id]))
      .run();
    await undo(id);
    expect(named(payees)).toEqual(['Mine']);
  });
});
