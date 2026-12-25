import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { payeeAliases } from '../../../db/schema/index.ts';
import { addCategory, addPayee, createTestDb } from '../../lib/testing.ts';
import { categoryFinder, cleanPayee, payeeFinder } from './names.ts';

let db: Db;
beforeEach(() => {
  db = createTestDb();
});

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
  const start = performance.now();
  for (let i = 0; i < 10_000; i++) cleanPayee(crafted);
  expect(performance.now() - start).toBeLessThan(2000);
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
