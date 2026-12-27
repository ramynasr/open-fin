import { expect, it } from 'vitest';
import type { PayeeRef } from '@/shared/reference';
import { findPayees, payeeNamed } from './payee-names';
import { testId } from './testing';

const payee = (id: number, name: string): PayeeRef => ({
  id: testId(id),
  name,
  usageCount: 1,
  defaultCategoryId: null,
});
const payees = ['Épicerie du Coin', 'Harbour Bakery', 'Old Bakery', 'épicerie du coin 2'].map(
  (name, index) => payee(index, name),
);
const names = (found: PayeeRef[]) => found.map(({ name }) => name);

it('finds part of a name without case and accents, in the order of the list', () => {
  expect(names(findPayees(payees, ' BAKERY ', 50))).toEqual(['Harbour Bakery', 'Old Bakery']);
  expect(names(findPayees(payees, 'epicerie', 50))).toEqual([
    'Épicerie du Coin',
    'épicerie du coin 2',
  ]);
  expect(findPayees(payees, 'rope', 50)).toEqual([]);
});

it('gives no more than it was asked for', () => {
  expect(names(findPayees(payees, '', 2))).toEqual(['Épicerie du Coin', 'Harbour Bakery']);
});

it('knows a payee by its whole name, where accents count', () => {
  expect(payeeNamed(payees, ' harbour  BAKERY')).toBe(payees[1]);
  expect(payeeNamed(payees, 'ÉPICERIE DU COIN')).toBe(payees[0]);
  expect(payeeNamed(payees, 'Epicerie du Coin')).toBeNull();
  expect(payeeNamed(payees, 'Harbour')).toBeNull();
});

it('gives the first of two with one name', () => {
  const [one, other] = [payee(1, 'Rope'), payee(2, 'rope')];
  expect(payeeNamed([one, other], 'ROPE')).toBe(one);
});

it('finds a payee that is new or has another name by now', () => {
  expect(findPayees(payees, 'rope', 50)).toEqual([]);
  const added = [...payees, payee(9, 'Rope')];
  expect(findPayees(added, 'rope', 50)).toEqual([added[4]]);
  expect(payeeNamed(added, 'rope')).toBe(added[4]);
  const renamed = added.map((one) => (one.name === 'Old Bakery' ? { ...one, name: 'Kiosk' } : one));
  expect(findPayees(renamed, 'kiosk', 50)).toEqual([renamed[2]]);
  expect(payeeNamed(renamed, 'kiosk')).toBe(renamed[2]);
  expect(payeeNamed(renamed, 'Old Bakery')).toBeNull();
});

it('reads the names of 2,000 payees once, however often it is asked', () => {
  let reads = 0;
  const many = Array.from({ length: 2000 }, (_, index) => ({
    ...payee(index, ''),
    get name() {
      reads += 1;
      return `Payee ${index}`;
    },
  }));
  for (const text of ['p', 'pa', 'pay', 'paye', 'payee', 'payee 1999']) {
    findPayees(many, text, 50);
    payeeNamed(many, text);
  }
  expect(reads).toBeLessThanOrEqual(4000);
  expect(findPayees(many, 'payee 1999', 50)).toEqual([many[1999]]);
  expect(payeeNamed(many, 'payee 1999')).toBe(many[1999]);
});
