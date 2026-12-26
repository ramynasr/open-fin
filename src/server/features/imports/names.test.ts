import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { categories, payeeAliases } from '../../../db/schema/index.ts';
import { addCategory, addPayee, createTestDb } from '../../lib/testing.ts';
import { categoryFinder, cleanPayee, payeeFinder } from './names.ts';
import { withinTime } from './testing.ts';

let db: Db;
beforeEach(() => {
  db = createTestDb();
});

/** As it was stored when the space between words made another name. */
const addOldCategory = (name: string, parentId: string | null) =>
  db
    .insert(categories)
    .values({ name, nameKey: name.toLowerCase(), kind: 'expense', parentId })
    .returning()
    .get().id;

it.each([
  ['TINY KETTLE CAFE #118', 'Tiny Kettle Cafe'],
  ['HOLLOW OAK GROCER 0042', 'Hollow Oak Grocer'],
  ['ZZ *COPPER KITE   CINEMA', 'Copper Kite Cinema'],
  ["L'ÉPICERIE DU CHÊNE", "L'Épicerie Du Chêne"],
  ['Mossy Pine Hydro', 'Mossy Pine Hydro'],
  ['E-TRANSFER R PUFFIN C1A2B3C4D5', 'E-Transfer R Puffin'],
  ['4111', '4111'],
  ['TINY KETTLE 12 # 34-A5 *', 'Tiny Kettle 12 # 34-A5 *'],
  ['TINY KETTLE - #12 * 34-A5', 'Tiny Kettle'],
  ['KETTLE#118', 'Kettle'],
  ['CAFÉ-7', 'Café'],
  ['7-CORNERS', '7-Corners'],
  ['  ', null],
  [null, null],
])('cleans %j to %j', (text, expected) => {
  expect(cleanPayee(text)).toBe(expected);
});

it('cleans a crafted name quickly', () => {
  // Marks and then digits, with an end that does not fit: a pattern would try every split.
  const crafted = `A${'#'.repeat(70)}${'1'.repeat(120)}!`;
  expect(cleanPayee(crafted)).toBe(crafted);
  withinTime(2000, () => {
    for (let i = 0; i < 10_000; i++) cleanPayee(crafted);
  });
});

it('finds a payee by its name and by its other spellings', () => {
  const grocer = addPayee(db, 'The Grocer');
  db.insert(payeeAliases)
    .values([
      { payeeId: grocer.id, match: 'exact', pattern: 'Hollow Oak Grocer' },
      { payeeId: grocer.id, match: 'starts_with', pattern: 'HOLLOW PINE' },
      { payeeId: grocer.id, match: 'contains', pattern: 'willow' },
    ])
    .run();
  const find = payeeFinder(db);
  for (const text of ['the grocer', 'HOLLOW OAK GROCER 0042', 'HOLLOW PINE 7', 'AT WILLOW 3']) {
    expect(find(cleanPayee(text), text)?.id, text).toBe(grocer.id);
  }
  expect(find('Hollow Oak', 'HOLLOW OAK')).toBeUndefined();
  // A payee that has the name now comes before an old spelling.
  const own = addPayee(db, 'Hollow Oak Grocer');
  expect(payeeFinder(db)('HOLLOW OAK GROCER', null)?.id).toBe(own.id);
});

it.each([
  ['the old one', ['QA  Top', 'QA Top']],
  ['the clean one', ['QA Top', 'QA  Top']],
])('finds the clean one of two that look the same, with %s added first', (_, names) => {
  // A parent from when the space between words made another name is found as well.
  const [food, home] = [addOldCategory('My  Food', null), addCategory(db, 'Home').id];
  const add = (name: string) =>
    name.includes('  ') ? addOldCategory(name, food) : addCategory(db, name, { parentId: food }).id;
  const ids = Object.fromEntries(names.map((name) => [name, add(name)]));
  const find = categoryFinder(db);
  for (const path of ['My Food > QA Top', 'My  Food > qa  top', 'QA Top', 'QA  Top']) {
    expect(find(path), path).toBe(ids['QA Top']);
  }
  addCategory(db, 'QA Top', { parentId: home });
  expect(categoryFinder(db)('QA Top'), 'there are two clean ones').toBeNull();
});

it('finds an old category by its whole path before a clean one under another', () => {
  const top = addOldCategory('QA  Top', null);
  const food = addCategory(db, 'Food').id;
  const nested = addCategory(db, 'QA Top', { parentId: food }).id;
  const find = categoryFinder(db);
  for (const path of ['QA Top', 'QA  Top']) expect(find(path), path).toBe(top);
  expect(find('Food > QA Top')).toBe(nested);
});

it('finds an old category that nothing else looks like', () => {
  const food = addOldCategory('My  Food', null);
  const top = addOldCategory('QA  Top', food);
  for (const path of ['QA Top', 'My Food > QA Top']) {
    expect(categoryFinder(db)(path), path).toBe(top);
  }
});

it('finds a category by its path or its name alone', () => {
  const food = addCategory(db, 'Food and drink');
  const groceries = addCategory(db, 'Groceries', { parentId: food.id });
  const trips = addCategory(db, 'Trips');
  const other = [food, trips].map(({ id }) => addCategory(db, 'Other', { parentId: id }).id);
  const find = categoryFinder(db);
  for (const path of ['Groceries', 'food and drink > GROCERIES', 'Food and drink:Groceries']) {
    expect(find(path), path).toBe(groceries.id);
  }
  expect(find('Food and drink / Groceries')).toBe(groceries.id);
  expect(find('Trips > Other')).toBe(other[1]);
  expect(find('Other'), 'there are two').toBeNull();
  expect(find('Trips > Groceries')).toBeNull();
});
