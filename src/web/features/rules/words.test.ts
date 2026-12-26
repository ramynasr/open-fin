import { expect, it } from 'vitest';
import type { RuleActions, RuleConditions } from '@/shared/rules';
import { testId, testReference } from '@/web/lib/testing';
import type { Lookup } from '../transactions/lookup';
import { describeActions, ruleTitle, sayConditions, searchTexts } from './words';

const byId = <T extends { id: string }>(records: T[]) =>
  new Map(records.map((record) => [record.id, record]));
const lookup: Lookup = {
  accounts: byId(testReference.accounts),
  categories: byId(testReference.categories),
  tags: byId(testReference.tags),
};

it.each<[RuleConditions, string]>([
  [
    { payee: { field: 'original', match: 'contains', groups: [['cafe'], ['coffee', 'bar']] } },
    'Bank text contains “cafe” or “coffee … bar”',
  ],
  [
    {
      payee: { field: 'payee', match: 'exact', groups: [['Harbour Bakery']] },
      amount: { direction: 'out', compare: { is: 'between', value: 1000, max: 123_456 } },
      accountIds: [testId(1), testId(99)],
    },
    'Payee is exactly “Harbour Bakery”, and money out between 10.00 and 1,234.56, and account is Everyday or a deleted account',
  ],
  [{ amount: { direction: 'in' } }, 'Money in'],
])('says what a rule looks for', (conditions, text) => {
  expect(sayConditions(conditions, lookup, false)).toBe(text);
});

it('leaves the figures out of what a rule looks for while amounts are hidden', () => {
  const amount = {
    direction: 'out',
    compare: { is: 'between', value: 1000, max: 123_456 },
  } as const;
  expect(sayConditions({ amount }, lookup, true)).toBe('Money out between •••• and ••••');
});

it('says what a rule does', () => {
  const actions: RuleActions = {
    ...{ payeeName: 'Bakery', categoryId: testId(11), addTagIds: [testId(30), testId(31)] },
    ...{ addNote: 'Bread', excludeFromPlan: true, excludeFromReports: false, reviewed: false },
  };
  expect(describeActions(actions, lookup)).toEqual([
    ...['Payee: Bakery', 'Category: Groceries', 'Add tags Cottage and Work', 'Note: Bread'],
    ...['Leave out of the plan', 'Count in reports', 'Mark as not reviewed'],
  ]);
  expect(describeActions({ categoryId: testId(99), addTagIds: [] }, lookup)).toEqual([
    'Category: a deleted category',
  ]);
});

it('looks for a rule by what it names, and not by how the app words it', () => {
  const conditions: RuleConditions = {
    payee: { field: 'original', match: 'contains', groups: [['juniper', 'lot'], ['curb']] },
  };
  const actions = { payeeName: 'Bakery', categoryId: testId(11), addTagIds: [testId(31)] };
  expect(searchTexts({ name: 'Bread', conditions, actions }, lookup)).toEqual([
    ...['Bread', 'juniper lot', 'curb', 'Bakery', 'Groceries', 'Work'],
  ]);
  expect(searchTexts({ name: 'Old', conditions: null, actions: null }, lookup)).toEqual(['Old']);
});

it('names a rule by what it does when it has no name', () => {
  const actions = { categoryId: testId(11) };
  expect(ruleTitle({ name: 'Bread', actions }, lookup)).toBe('Bread');
  expect(ruleTitle({ name: '', actions }, lookup)).toBe('Category: Groceries');
  expect(ruleTitle({ name: '', actions: {} }, lookup)).toBe('Stop here');
  expect(ruleTitle({ name: '', actions: null }, lookup)).toBe('Unreadable rule');
});
