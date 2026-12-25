import { describe, expect, it } from 'vitest';
import type { CsvMapping } from '@/shared/imports';
import { csvMapping } from '@/shared/imports';
import { directionWords, missingHalf, roleOf, withRole, withWord } from './column-roles';

const mapping = (values: Partial<CsvMapping> = {}) =>
  csvMapping.parse({
    ...{ format: 'csv', delimiter: ',', hasHeader: true, date: 0, dateOrder: 'YMD', decimal: '.' },
    ...{ amount: { kind: 'signed', column: 2 }, payee: [1], ...values },
  });
const rolesOf = (from: CsvMapping, count = 5) =>
  Array.from({ length: count }, (_, column) => roleOf(from, column));

describe('the role of a column', () => {
  it('comes from the mapping, whatever kind of amount it has', () => {
    expect(rolesOf(mapping({ memo: [3], balance: 4 }))).toEqual([
      ...['date', 'payee', 'amount', 'memo', 'balance'],
    ]);
    const two = mapping({ amount: { kind: 'debitCredit', debit: 2, credit: 3 } });
    expect(rolesOf(two)).toEqual(['date', 'payee', 'out', 'in', 'none']);
    const typed = mapping({
      amount: { kind: 'typed', column: 2, type: 3, out: ['Debit'], in: [] },
    });
    expect(rolesOf(typed)).toEqual(['date', 'payee', 'amount', 'direction', 'none']);
    const both = mapping({ amount: { kind: 'perCurrency', columns: { CAD: 2, USD: 3 } } });
    expect(rolesOf(both)).toEqual(['date', 'payee', 'CAD', 'USD', 'none']);
  });
});

describe('giving a column a role', () => {
  it('takes it from the column that had it, where only one can', () => {
    expect(rolesOf(withRole(mapping(), 3, 'date'))).toEqual([
      ...['none', 'payee', 'amount', 'date', 'none'],
    ]);
    expect(rolesOf(withRole(mapping(), 2, 'none')).at(2)).toBe('none');
  });

  it('adds a column to those that can have it together, after the others', () => {
    expect(withRole(mapping({ payee: [3] }), 1, 'payee').payee).toEqual([3, 1]);
    expect(withRole(mapping({ memo: [3, 4] }), 3, 'notes')).toMatchObject({ memo: [4], notes: 3 });
  });

  it('gives the amount the kind that its columns make', () => {
    const half = withRole(mapping(), 2, 'out');
    expect(missingHalf(half), 'both are needed').toBe('in');
    const two = withRole(half, 3, 'in');
    expect(two.amount).toEqual({ kind: 'debitCredit', debit: 2, credit: 3 });
    expect(missingHalf(two)).toBeNull();
    const signed = withRole(two, 4, 'amount');
    expect(signed.amount, 'one amount takes the place of two').toEqual({
      ...{ kind: 'signed', column: 4 },
    });
    expect(rolesOf(signed)).toEqual(['date', 'payee', 'none', 'none', 'amount']);
    expect(withRole(mapping(), 3, 'direction').amount).toEqual({
      ...{ kind: 'typed', column: 2, type: 3, out: [], in: [] },
    });
    expect(withRole(mapping(), 3, 'USD').amount).toEqual({
      ...{ kind: 'perCurrency', columns: { USD: 3 } },
    });
  });

  it('leaves the other use of a column that has two', () => {
    const typed = { kind: 'typed' as const, column: 2, type: 1, out: ['Sale'], in: ['Refund'] };
    const both = mapping({ amount: typed, payee: [1], memo: [3] });
    expect(roleOf(both, 1)).toBe('payee');
    expect(withRole(both, 1, 'memo')).toMatchObject({ amount: typed, payee: [], memo: [3, 1] });
    const direction = withRole(both, 1, 'none');
    expect(direction).toMatchObject({ amount: typed, payee: [] });
    expect(roleOf(direction, 1), 'and shows it').toBe('direction');
    expect(withRole(direction, 1, 'none').amount).toEqual({ kind: 'signed', column: 2 });
  });

  it('says when half of a pair is missing, and leaves all else to the server', () => {
    const typed = withRole(mapping(), 3, 'direction');
    expect(missingHalf(withRole(typed, 2, 'none'))).toBe('amount');
    expect(missingHalf(withRole(mapping(), 0, 'none'))).toBeNull();
    expect(missingHalf(withRole(mapping(), 2, 'none'))).toBeNull();
  });
});

describe('the words for a direction', () => {
  const words = ['Achat', 'Dépôt', 'Frais'];
  const columns = [0, 1, 2, 3].map((index) => ({
    ...{ index, name: null, samples: words.slice(0, 1), words: index === 3 ? words : [] },
  }));

  it('are all of the column, and mean nothing until the owner says so', () => {
    const typed = withRole(mapping(), 3, 'direction');
    expect(directionWords(typed, columns)).toEqual(words.map((word) => ({ word, way: null })));
    const placed = withWord(withWord(typed, 'Achat', 'out'), 'Dépôt', 'in');
    expect(placed.amount).toMatchObject({ out: ['Achat'], in: ['Dépôt'] });
    expect(directionWords(placed, columns).map(({ way }) => way)).toEqual(['out', 'in', null]);
  });

  it('are the same with other accents and capitals, and move from one way to the other', () => {
    const amount = { kind: 'typed' as const, column: 2, type: 3, out: ['depot'], in: [] };
    const typed = mapping({ amount });
    expect(directionWords(typed, columns)[1]).toEqual({ word: 'Dépôt', way: 'out' });
    expect(withWord(typed, 'Dépôt', 'in').amount).toMatchObject({ out: [], in: ['Dépôt'] });
  });
});
