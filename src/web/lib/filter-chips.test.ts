import { describe, expect, it } from 'vitest';
import type { Filter } from '@/shared/filters';
import { filterChips, withoutFilter } from './filter-chips';
import { testId, testReference } from './testing';

const labels = (filter: Filter) => filterChips(filter, testReference).map(({ label }) => label);

describe('filter chips', () => {
  it.each<[string, Filter]>([
    ['Text: “tea”', { text: 'tea' }],
    ['Account: Everyday or Old savings', { accountIds: [testId(1), testId(2)] }],
    ['Category: Food, Fuel, Pay or 2 more', { categoryIds: [10, 14, 16, 11, 12].map(testId) }],
    ['Category: Uncategorised', { uncategorised: true }],
    ['Category: Fuel or Food itself', { categoryIds: [testId(14)], ownCategoryIds: [testId(10)] }],
    [
      'Tag: all except Work or Untagged',
      { tagIds: [testId(31)], untagged: true, exclude: ['tags'] },
    ],
    ['Payee: Unknown', { payeeIds: [testId(99)] }],
    ['Payee: all except No payee', { except: { noPayee: true } }],
    [
      'Category: Food, but not Groceries or Food itself',
      {
        categoryIds: [testId(10)],
        except: { categoryIds: [testId(11)], ownCategoryIds: [testId(10)] },
      },
    ],
    ['Payee: all except No payee', { noPayee: true, exclude: ['payees'] }],
    ['Date: Last quarter', { dates: { kind: 'last-full', count: 1, unit: 'quarter' } }],
    ['Amount: 10.00 to 1,250.00', { minAmount: 1000, maxAmount: 125_000 }],
    ['Amount: 10.00 or more', { minAmount: 1000 }],
    ['Amount: up to 20.00', { maxAmount: 2000 }],
    ['Status: Pending', { status: 'pending' }],
    ['Not reviewed', { reviewed: false }],
    ['Flagged', { flagged: true }],
    ['With files', { hasFiles: true }],
    ['Without files', { hasFiles: false }],
    ['Kind: Income or Transfer', { kinds: ['income', 'transfer'] }],
    ['Counts as spending', { countsAs: 'expense' }],
    ['Money in', { direction: 'in' }],
    ['Money out', { direction: 'out' }],
    ['In reports', { inReports: true }],
    ['Left out of reports', { inReports: false }],
  ])('says %s', (label, filter) => {
    expect(labels(filter)).toEqual([label]);
  });

  it('says what a category is under when another one has its name', () => {
    const [food, groceries, bakeries] = [10, 11, 18].map(testId);
    const categories = testReference.categories.flatMap((category) => {
      if (category.id !== testId(14)) return [category];
      // Under Car: a second "Groceries", and a "Bakeries" that differs by its case.
      return [
        { ...category, id: testId(28), name: 'Groceries' },
        { ...category, id: testId(29), name: 'BAKERIES' },
      ];
    });
    const [chip] = filterChips(
      { categoryIds: [food, groceries, bakeries, testId(28)].map(String) },
      { ...testReference, categories },
    );
    expect(chip?.label).toBe(
      'Category: Food, Food › Groceries, Food › Groceries › Bakeries or Car › Groceries',
    );
  });

  it('has one chip for each part, and none for an empty one', () => {
    expect(labels({ text: ' ', accountIds: [], uncategorised: false, minAmount: 0 })).toEqual([
      'Amount: 0.00 or more',
    ]);
  });

  it('takes one part off with everything that belongs to it', () => {
    const filter: Filter = {
      categoryIds: [testId(10)],
      ownCategoryIds: [testId(13)],
      uncategorised: true,
      tagIds: [testId(30)],
      exclude: ['categories', 'tags'],
      except: { categoryIds: [testId(11)] },
    };
    expect(withoutFilter(filter, 'category')).toEqual({ tagIds: [testId(30)], exclude: ['tags'] });
  });
});

it('masks amounts while they are hidden', () => {
  const chips = filterChips({ minAmount: 1000, maxAmount: 5000 }, testReference, true);
  expect(chips.map(({ label }) => label)).toEqual(['Amount: •••• to ••••']);
});
