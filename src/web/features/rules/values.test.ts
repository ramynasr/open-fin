import { describe, expect, it } from 'vitest';
import type { RuleItem } from '@/shared/rules';
import { testId } from '@/web/lib/testing';
import { testRow } from '../transactions/testing';
import { emptyValues, type RuleValues, readValues, valuesLike, valuesOf } from './values';
import { joinWords, splitWords } from './words';

const read = (values: Partial<RuleValues>) => readValues({ ...emptyValues, ...values });
const fuel = { categoryId: testId(14) };

describe('words of a text', () => {
  it.each([
    ['cafe lune', ['cafe', 'lune']],
    ['  "cafe lune"  ouest ', ['cafe lune', 'ouest']],
    ['"not closed', ['not closed']],
    ['a "" b', ['a', 'b']],
    ['""', []],
  ])('reads %s', (text, words) => expect(splitWords(text)).toEqual(words));

  it('writes them so that they read the same', () => {
    const words = ['cafe lune', 'ouest'];
    expect(joinWords(words)).toBe('"cafe lune" ouest');
    expect(splitWords(joinWords(words))).toEqual(words);
  });
});

describe('what the form describes', () => {
  it('is a rule with only what was filled in', () => {
    const { rule, errors } = read({ texts: ['north "fuel stop"', '', 'gas'], ...fuel });
    expect(errors).toEqual({});
    expect(rule).toEqual({
      ...{ name: '', stopProcessing: false, applyToManual: false },
      conditions: {
        payee: { field: 'original', match: 'contains', groups: [['north', 'fuel stop'], ['gas']] },
      },
      actions: fuel,
    });
  });

  it('takes any other text as a whole', () => {
    const { rule } = read({ match: 'exact', texts: [' "North" fuel '], ...fuel });
    expect(rule?.conditions.payee?.groups).toEqual([['"North" fuel']]);
  });

  it('leaves out what is hidden in the form', () => {
    const amount = { value: 500, max: 900 };
    expect(read({ ...fuel, ...amount, direction: 'in' }).rule?.conditions).toEqual({
      amount: { direction: 'in' },
    });
    expect(
      read({ ...fuel, ...amount, direction: 'out', compare: 'less' }).rule?.conditions,
    ).toEqual({ amount: { direction: 'out', compare: { is: 'less', value: 500 } } });
  });

  it.each<[Partial<RuleValues>, object]>([
    [fuel, { 'texts.0': 'Choose what the rule looks for' }],
    [{ texts: ['fuel'] }, { categoryId: 'Choose what the rule does' }],
    [
      { ...fuel, match: 'regex', texts: ['', 'fuel', '(a'] },
      { 'texts.2': expect.any(String) as string },
    ],
    [{ ...fuel, direction: 'out', compare: 'equals' }, { value: 'Enter an amount' }],
    [
      { ...fuel, direction: 'out', compare: 'between', value: 900, max: 100 },
      { max: 'Enter the larger amount here' },
    ],
    [
      { ...fuel, direction: 'out', compare: 'between', value: 900 },
      { max: expect.any(String) as string },
    ],
    [{ texts: ['fuel'], payeeName: 'x'.repeat(201) }, { payeeName: 'Use at most 200 characters' }],
    [
      { ...fuel, match: 'regex', texts: Array(4).fill('\\w(?:[^c]{50}){3}!') },
      { 'texts.0': expect.stringContaining('too large together') as string },
    ],
  ])('says what is wrong at the field: %j', (values, errors) => {
    expect(read(values)).toEqual({ errors });
  });

  it('shows a stored rule and gives it back as it was', () => {
    const stored = {
      ...{ name: 'Fuel', stopProcessing: true, applyToManual: true },
      conditions: {
        payee: { field: 'payee', match: 'contains', groups: [['north shore', 'fuel'], ['gas']] },
        accountIds: [testId(1)],
        amount: { direction: 'out', compare: { is: 'between', value: 100, max: 900 } },
      },
      actions: {
        ...{ payeeName: 'Fuel stop', ...fuel, addTagIds: [testId(31)], addNote: 'Filled up' },
        ...{ excludeFromPlan: false, excludeFromReports: true, reviewed: true },
      },
    } satisfies Partial<RuleItem>;
    const item: RuleItem = {
      ...{
        id: testId(60),
        enabled: true,
        matchCount: 0,
        lastMatchedAt: null,
        version: 'v1',
        problems: [],
      },
      ...stored,
    };
    expect(readValues(valuesOf(item)).rule).toEqual(stored);
    expect(valuesOf({ ...item, conditions: null, actions: null })).toMatchObject({
      ...{ name: 'Fuel', texts: [''], categoryId: null },
    });
  });
});

describe('what a stored rule does beyond the form', () => {
  const stored = (actions: object): RuleItem => ({
    ...{ id: testId(60), name: 'Sent', enabled: true, stopProcessing: false, applyToManual: false },
    conditions: { payee: { field: 'original', match: 'starts_with', groups: [['Sent']] } },
    ...{ actions, matchCount: 0, lastMatchedAt: null, version: 'v1', problems: [] },
  });

  it('keeps the payee from the text, for as long as the text is a beginning', () => {
    const values = valuesOf(stored({ payeeFromText: true, addNote: 'Sent' }));
    expect(readValues(values).rule?.actions).toEqual({ payeeFromText: true, addNote: 'Sent' });
    expect(readValues({ ...values, match: 'contains' }).rule?.actions).toEqual({ addNote: 'Sent' });
    // A name that was there before does not go along, and is back without it.
    const named = { ...values, payeeName: 'Robin' };
    expect(readValues(named).rule?.actions).not.toHaveProperty('payeeName');
    const off = { ...named, payeeFromText: false };
    expect(readValues(off).rule?.actions).toEqual({ payeeName: 'Robin', addNote: 'Sent' });
  });

  it('keeps an action that it does not know, also when that is all', () => {
    const later = { fromLater: ['x'] };
    for (const actions of [later, { ...later, addNote: 'Sent' }]) {
      const values = { ...valuesOf(stored(actions)), name: 'Another name' };
      const { rule, errors } = readValues(values);
      expect(errors).toEqual({});
      expect(rule).toMatchObject({ name: 'Another name', stopProcessing: false });
      expect(rule?.actions).toEqual(actions);
    }
    expect(readValues(valuesOf(stored({}))).errors).toEqual({
      categoryId: 'Choose what the rule does',
    });
  });
});

describe('a rule like a transaction', () => {
  it('looks for the bank text without its numbers', () => {
    const row = testRow(100, { originalDescription: 'HARBOUR BAKERY #204 "QUAY" 8871' });
    expect(valuesLike(row)).toMatchObject({
      ...{ field: 'original', match: 'contains', texts: ['HARBOUR BAKERY QUAY'] },
      ...{ payeeName: 'Harbour Bakery', categoryId: testId(11) },
    });
  });

  it('looks for the whole bank text when it has nothing but numbers', () => {
    expect(valuesLike(testRow(100, { originalDescription: '4411 88-2' }))).toMatchObject({
      ...{ match: 'exact', texts: ['4411 88-2'] },
    });
  });

  it('looks for the payee of an entry by hand, and among entries by hand', () => {
    const values = valuesLike(testRow(100));
    expect(values).toMatchObject({ field: 'payee', match: 'exact', texts: ['Harbour Bakery'] });
    expect(values.applyToManual).toBe(true);
    expect(values.payeeName).toBeUndefined();
  });
});
