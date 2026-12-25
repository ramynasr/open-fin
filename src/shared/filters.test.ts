import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  changeFilter,
  type Filter,
  filterFromParams,
  filterQuery,
  filterSchema,
  filterSearch,
  filterToParams,
  longestText,
  mostRecords,
  tidyFilter,
  toLedgerFilter,
  unreadableParams,
} from './filters.ts';

const [a, b] = ['01890000-0000-7000-8000-00000000000a', '01890000-0000-7000-8000-00000000000b'];

/** `Required`, so that a new field has to be added here, and is then known to survive the URL. */
const everything: Required<Filter> = {
  text: 'café & co, "50%" off',
  accountIds: [a],
  categoryIds: [a, b],
  ownCategoryIds: [b],
  uncategorised: true,
  tagIds: [b],
  untagged: true,
  payeeIds: [a, b],
  noPayee: true,
  exclude: ['accounts', 'tags'],
  except: { categoryIds: [b], ownCategoryIds: [a], uncategorised: true, payeeIds: [b] },
  dates: { kind: 'last-full', count: 3, unit: 'quarter' },
  minAmount: 1000,
  maxAmount: 250_050,
  status: 'pending',
  reviewed: false,
  flagged: true,
  hasFiles: false,
  kinds: ['expense', 'transfer'],
  countsAs: 'expense',
  inReports: true,
  direction: 'in',
};

/** What reaches the other side of a real URL. */
const throughUrl = (filter: Filter) => {
  const url = new URLSearchParams(filterToParams(filter)).toString();
  return { url, filter: filterFromParams(Object.fromEntries(new URLSearchParams(url))) };
};

describe('a filter in the URL', () => {
  it('comes back the same', () => {
    expect(throughUrl(everything).filter).toEqual(everything);
    expect(throughUrl({}).url).toBe('');
  });

  it.each<[string, Filter]>([
    ['date=all', { dates: { kind: 'all' } }],
    [
      'date=2026-01-05..2026-02-03',
      { dates: { kind: 'fixed', from: '2026-01-05', to: '2026-02-03' } },
    ],
    ['date=2026-01-05..', { dates: { kind: 'since', from: '2026-01-05' } }],
    ['date=last-1-month', { dates: { kind: 'last-full', count: 1, unit: 'month' } }],
    ['date=recent-12-month', { dates: { kind: 'recent', count: 12, unit: 'month' } }],
    ['amount=0..500', { minAmount: 0, maxAmount: 500 }],
    ['amount=500..', { minAmount: 500 }],
    ['amount=..500', { maxAmount: 500 }],
    [`category=not.${a}.none`, { categoryIds: [a], uncategorised: true, exclude: ['categories'] }],
    ['tag=none', { untagged: true }],
    [`category=${b}.own_${a}.none`, { categoryIds: [b], ownCategoryIds: [a], uncategorised: true }],
    [`category=not.own_${a}`, { ownCategoryIds: [a], exclude: ['categories'] }],
    [`payee=not.${a}.none`, { payeeIds: [a], noPayee: true, exclude: ['payees'] }],
    [
      `category=${a}.${b}.not.own_${a}.none`,
      { categoryIds: [a, b], except: { ownCategoryIds: [a], uncategorised: true } },
    ],
    [
      `account=${a}.not.${b}&payee=${b}.not.none`,
      { accountIds: [a], payeeIds: [b], except: { accountIds: [b], noPayee: true } },
    ],
    ['reviewed=yes&flagged=no', { reviewed: true, flagged: false }],
    ['files=yes', { hasFiles: true }],
    ['kind=income', { kinds: ['income'] }],
    ['counts=income', { countsAs: 'income' }],
    ['direction=out', { direction: 'out' }],
    ['reports=no', { inReports: false }],
  ])('reads as %s', (url, filter) => {
    expect(throughUrl(filter)).toEqual({ url, filter });
  });

  it('is the same for the same filter, however it was put together', () => {
    const mixed: Filter = { tagIds: [], untagged: false, categoryIds: [b, a, b], text: ' tea ' };
    expect(filterToParams(mixed)).toEqual({ q: 'tea', category: `${a}.${b}` });
    // Leaving out nothing is no filter.
    expect(tidyFilter({ exclude: ['payees'], payeeIds: [], untagged: false })).toEqual({});
    // Three ways to leave out the same two.
    const left = { payeeIds: [a, b], exclude: ['payees' as const] };
    expect(tidyFilter({ except: { payeeIds: [b, a] } })).toEqual(left);
    expect(tidyFilter({ ...left, payeeIds: [b], except: { payeeIds: [a] } })).toEqual(left);
  });

  it.each([
    'account=everyday',
    `account=own_${a}`,
    'category=own_',
    'category=not',
    `category=${a}.not`,
    `category=not.${a}.not.${b}`,
    `category=none.${a}`,
    'date=2026-02-30..',
    'date=2026-02-01..2026-01-01',
    'date=recent-0-month',
    'amount=..',
    'amount=12.50..',
    'amount=900..100',
    'status=maybe',
    'kind=income.other',
    'counts=transfer',
    'direction=up',
    'reviewed=1',
  ])('leaves out %s, and the server refuses it', (url) => {
    const params = Object.fromEntries(new URLSearchParams(`${url}&q=tea`));
    expect(filterFromParams(params)).toEqual({ text: 'tea' });
    expect(filterSearch(params)).toEqual({ q: 'tea' });
    expect(unreadableParams(params)).toEqual([url.split('=')[0]]);
    expect(filterQuery.safeParse(params).success).toBe(false);
  });

  it('has a most of records and of text, which the server refuses to go over', () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => a.slice(0, -4) + String(1000 + index)).join('.');
    const ends = (params: object) => filterQuery.safeParse(params).success;
    expect(ends({ payee: ids(mostRecords - 1), category: b, q: 'x'.repeat(longestText) })).toBe(
      true,
    );
    // Those left out count too.
    expect(ends({ payee: ids(mostRecords), category: `not.${b}` })).toBe(false);
    expect(ends({ q: 'x'.repeat(longestText + 1) })).toBe(false);
  });

  it('can be part of a longer query', () => {
    const query = z.object({ sort: z.array(z.string()) }).and(filterQuery);
    // A param that is repeated arrives as a list. The filter's own are never repeated.
    const sort = ['date', 'amount'];
    expect(query.parse({ sort, tag: 'none' })).toEqual({ sort, untagged: true });
    expect(query.safeParse({ sort, tag: ['none', a] }).success).toBe(false);
  });
});

describe('filterSchema', () => {
  it('accepts a full filter, and refuses names it does not know', () => {
    expect(filterSchema.parse(everything)).toEqual(everything);
    // A misspelt filter that was ignored would match every record.
    expect(filterSchema.safeParse({ accountId: [a] }).success).toBe(false);
    expect(filterSchema.safeParse({ except: { accountId: [a] } }).success).toBe(false);
    expect(filterSchema.safeParse({ minAmount: 2, maxAmount: 1 }).success).toBe(false);
  });
});

describe('changeFilter', () => {
  it('changes what differs between two filters, and leaves the rest', () => {
    const before: Filter = {
      text: 'tea',
      categoryIds: [a],
      exclude: ['categories'],
      status: 'pending',
    };
    const after: Filter = { text: 'tea', categoryIds: [a], minAmount: 500 };
    const filter: Filter = {
      ...before,
      text: 'coffee',
      payeeIds: [b],
      exclude: ['categories', 'payees'],
    };
    expect(changeFilter(filter, before, after)).toEqual({
      text: 'coffee',
      categoryIds: [a],
      payeeIds: [b],
      exclude: ['payees'],
      minAmount: 500,
    });
    expect(changeFilter(filter, before, before)).toEqual(filter);
  });
});

describe('text in a filter', () => {
  it.each(['', '   ', '\n'])('is none when it is %j', (text) => {
    expect(filterSchema.parse({ text })).toEqual({});
    expect(tidyFilter({ text })).toEqual({});
  });

  it('is stored as the URL and the chips have it', () => {
    expect(filterSchema.parse({ text: ' green tea ' })).toEqual({ text: 'green tea' });
  });
});

describe('toLedgerFilter', () => {
  it('passes every part on, with the range worked out for the day', () => {
    const { dates: _, ...rest } = everything;
    expect(toLedgerFilter(everything, 'reports', '2026-05-17')).toEqual({
      ...rest,
      scope: 'reports',
      from: '2025-07-01',
      to: '2026-03-31',
    });
  });

  it('has no dates when the filter has none, so that later dates are found too', () => {
    expect(toLedgerFilter({}, 'all', '2026-05-17')).toEqual({ scope: 'all' });
  });

  it.each([
    ['2026-01-01', '2025-10-01', '2025-12-31'],
    ['2026-03-31', '2025-10-01', '2025-12-31'],
    ['2026-04-01', '2026-01-01', '2026-03-31'],
  ])('moves a stored rule along with the day: on %s', (on, from, to) => {
    const filter: Filter = { dates: { kind: 'last-full', count: 1, unit: 'quarter' } };
    expect(toLedgerFilter(filter, 'all', on)).toEqual({ scope: 'all', from, to });
  });
});
