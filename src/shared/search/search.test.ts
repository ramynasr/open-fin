import { describe, expect, it } from 'vitest';
import type { DateRangeSpec } from '../dates.ts';
import {
  type Filter,
  filterSchema,
  filterToParams,
  longestText,
  mostRecords,
  type RecordList,
  tidyFilter,
} from '../filters.ts';
import { type NameSource, searchNames } from './names.ts';
import { parseSearch } from './parse.ts';
import { printSearch } from './print.ts';

const id = (number: number) => `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;
const category = (number: number, name: string, parent?: number, hidden = false) => ({
  id: id(number),
  name,
  parentId: parent ? id(parent) : null,
  kind: 'expense' as const,
  colour: null,
  icon: null,
  hidden,
  systemKey: null,
});
const account = (number: number, name: string, closed = false) => ({
  id: id(number),
  name,
  kind: 'cash' as const,
  type: 'chequing' as const,
  currency: 'CAD' as const,
  closed,
  hidden: false,
  sortOrder: number,
});
const payee = (number: number, name: string) => ({
  id: id(number),
  name,
  usageCount: 1,
  defaultCategoryId: null,
});
const source: NameSource = {
  accounts: [
    account(1, 'Everyday'),
    account(2, 'Savings'),
    account(3, 'Savings', true),
    account(4, 'Joint'),
    account(5, 'Joint'),
    account(6, 'Epargne', true),
    account(7, 'Épargne'),
    account(8, 'Old card', true),
  ],
  categories: [
    category(10, 'Food'),
    category(11, 'Groceries', 10),
    category(12, 'Other', 10),
    category(13, 'Food', 10),
    category(14, 'Épicerie fine', 10),
    category(20, 'Home'),
    category(21, 'Other', 20),
    category(22, 'A > B'),
    category(23, 'None'),
    // Hidden, and named exactly as what is meant by a looser way of matching.
    category(24, 'Pets', undefined, true),
    category(25, 'Pets', 20),
    category(26, 'Cafes', undefined, true),
    category(27, 'Cafés', 20),
  ],
  tags: ['Trip', 'gift, wrapped', '#1', '=x', '-off', 'a"b', '“curly”'].map((name, index) => ({
    id: id(30 + index),
    name,
    colour: null,
  })),
  payees: [
    payee(50, 'Gentle Turnip Grocer'),
    payee(51, 'Cafe'),
    payee(52, 'Café'),
    payee(53, 'Shop: north'),
    payee(54, 'かぎ'),
  ],
};
const names = searchNames(source);
const today = '2026-07-15';
const read = (text: string) => parseSearch(text, { names, today });
const filterOf = (text: string) => {
  const { filter, problems } = read(text);
  expect(problems, text).toEqual([]);
  return filter;
};
const print = (filter: Filter) => printSearch(filter, names);
/** The part of the text each problem is about, with what it says. */
const problemsOf = (text: string) =>
  read(text).problems.map(({ start, end, message }) => [text.slice(start, end), message]);

describe('parseSearch', () => {
  it.each<[string, Filter]>([
    ['', {}],
    ['  tea ', { text: 'tea' }],
    ['green tea', { text: 'green tea' }],
    ['12:30 5" -5 - a, b', { text: '12:30 5" -5 - a, b' }],
    ['"note: buy ""this"""', { text: 'note: buy "this"' }],
    [
      'category:groceries amount:>50 date:this-month',
      {
        categoryIds: [id(11)],
        minAmount: 5001,
        dates: { kind: 'recent', count: 1, unit: 'month' },
      },
    ],
    ['tea is:pending', { text: 'tea', status: 'pending' }],
    ['Category:GROCERIES,home', { categoryIds: [id(11), id(20)] }],
    ['category:groceries, home', { categoryIds: [id(11), id(20)] }],
    ['category:"Food > Other",none', { categoryIds: [id(12)], uncategorised: true }],
    ['category:food>other', { categoryIds: [id(12)] }],
    ['category:food', { categoryIds: [id(10)] }],
    ['category:=food,="Home"', { ownCategoryIds: [id(10), id(20)] }],
    ['category:"epicerie fine"', { categoryIds: [id(14)] }],
    ['category:"none"', { categoryIds: [id(23)] }],
    ['category:pets,cafes', { categoryIds: [id(25), id(27)] }],
    ['account:epargne,"old card"', { accountIds: [id(7), id(8)] }],
    ['payee:"Gentle Turnip Grocer"', { payeeIds: [id(50)] }],
    ['payee:“gentle turnip grocer”', { payeeIds: [id(50)] }],
    ['payee:cafe', { payeeIds: [id(51)] }],
    ['payee:CAFÉ', { payeeIds: [id(52)] }],
    ['payee:"shop: north"', { payeeIds: [id(53)] }],
    ['tag:"a""b","gift, wrapped"', { tagIds: [id(31), id(35)] }],
    ['account:savings', { accountIds: [id(2)] }],
    [`account:#${id(5)}`, { accountIds: [id(5)] }],
    ['-tag:trip', { tagIds: [id(30)], exclude: ['tags'] }],
    [
      'category:food -category:groceries -category:none',
      { categoryIds: [id(10)], except: { categoryIds: [id(11)], uncategorised: true } },
    ],
    ['amount:50', { minAmount: 5000, maxAmount: 5000 }],
    ['amount>=50 amount<$1,000.50', { minAmount: 5000, maxAmount: 100049 }],
    ['amount:> 50', { minAmount: 5001 }],
    ['amount:12,50..20', { minAmount: 1250, maxAmount: 2000 }],
    ['amount:..20', { maxAmount: 2000 }],
    ['kind:income,transfers', { kinds: ['income', 'transfer'] }],
    ['-kind:transfer', { kinds: ['income', 'expense'] }],
    ['is:refund not:reviewed', { countsAs: 'expense', direction: 'in', reviewed: false }],
    ['is:uncategorised is:untagged', { uncategorised: true, untagged: true }],
    ['not:untagged -is:flagged', { untagged: true, exclude: ['tags'], flagged: false }],
    ['has:file', { hasFiles: true }],
    ['-has:Files tea', { hasFiles: false, text: 'tea' }],
    ['not:in-reports is:out', { inReports: false, direction: 'out' }],
    ['"(category:food)" is:out', { text: '(category:food)', direction: 'out' }],
    ['amount:50 "..100"', { minAmount: 5000, maxAmount: 5000, text: '..100' }],
    ['(tea) +milk ..5', { text: '(tea) +milk ..5' }],
    // Text that only looks a little like a part of a field.
    ['amount:50 to mum', { minAmount: 5000, maxAmount: 5000, text: 'to mum' }],
    ['amount:50 - tea', { minAmount: 5000, maxAmount: 5000, text: '- tea' }],
    ['amount:50 7up', { minAmount: 5000, maxAmount: 5000, text: '7up' }],
    ['tag:trip 24', { tagIds: [id(30)], text: '24' }],
    ['date of payment, so it is :)', { text: 'date of payment, so it is :)' }],
  ])('reads %s', (text, expected) => {
    expect(filterOf(text)).toEqual(tidyFilter(expected));
  });

  it.each<[string, DateRangeSpec]>([
    ['last-month', { kind: 'last-full', count: 1, unit: 'month' }],
    ['last-3-months', { kind: 'last-full', count: 3, unit: 'month' }],
    ['recent-2-quarters', { kind: 'recent', count: 2, unit: 'quarter' }],
    ['ytd', { kind: 'recent', count: 1, unit: 'year' }],
    ['all', { kind: 'all' }],
    ['today', { kind: 'fixed', from: today, to: today }],
    ['yesterday', { kind: 'fixed', from: '2026-07-14', to: '2026-07-14' }],
    ['2026-02', { kind: 'fixed', from: '2026-02-01', to: '2026-02-28' }],
    ['2026-Q2', { kind: 'fixed', from: '2026-04-01', to: '2026-06-30' }],
    ['2025', { kind: 'fixed', from: '2025-01-01', to: '2025-12-31' }],
    ['2025..2026-02', { kind: 'fixed', from: '2025-01-01', to: '2026-02-28' }],
    ['2026-03-05..', { kind: 'since', from: '2026-03-05' }],
    ['..2026-03', { kind: 'fixed', from: '0001-01-01', to: '2026-03-31' }],
    ['>=2026-03', { kind: 'since', from: '2026-03-01' }],
    ['>2026-03', { kind: 'since', from: '2026-04-01' }],
    // Until today there would be nothing.
    ['>today', { kind: 'fixed', from: '2026-07-16', to: '9999-12-31' }],
    ['>=2027', { kind: 'fixed', from: '2027-01-01', to: '9999-12-31' }],
    ['2027..', { kind: 'fixed', from: '2027-01-01', to: '9999-12-31' }],
    // Here the end is written out.
    ['2026-03..today', { kind: 'since', from: '2026-03-01' }],
    ['<2026-03-01', { kind: 'fixed', from: '0001-01-01', to: '2026-02-28' }],
  ])('reads the date %s', (text, dates) => {
    expect(filterOf(`date:${text}`)).toEqual({ dates });
  });

  it.each([
    ['catgory:food', 'catgory:food', /There is no field “catgory”/],
    ['tea https://a.example', 'https://a.example', /There is no field “https”/],
    ['category:foo', 'foo', /No category is called “foo”/],
    ['category:food,foo', 'foo', /No category is called “foo”/],
    ['category:other', 'other', /Several categories .* "Food > other"/],
    ['account:joint', 'joint', /Several accounts/],
    ['category:', '', /Write a category here/],
    ['account: x', '', /Write an account here/],
    ['payee:"Gentle', '"Gentle', /closing quotation mark is missing/],
    ['payee:"Cafe"x', 'x', /a space after/],
    ['payee:x"Cafe"', 'x"Cafe"', /all of the name/],
    ['tag:#nothing', '#nothing', /not the id/],
    ['tag:trip tag:"-off"', 'tag:"-off"', /once already/],
    ['tea -coffee', '-coffee', /cannot be left out/],
    ['tea is:pending milk', 'tea is:pending milk', /in one place/],
    ['"tea" milk', '"tea" milk', /in one place/],
    ['""', '""', /nothing between/],
    ['amount:-50', '-50', /without a sign/],
    ['amount:>-50', '>-50', /without a sign/],
    ['amount:50USD', '50USD', /Not an amount/],
    ['amount:100..50', '100..50', /Not an amount/],
    ['amount:<0', '<0', /Not an amount/],
    ['amount:>50 amount:<20', 'amount:<20', /contradicts/],
    ['-amount:50', '-amount:50', /minus sign/],
    ['date:last-30-days', 'last-30-days', /Not a date/],
    ['date:2026-02-30', '2026-02-30', /Not a date/],
    ['date:9999', '9999', /Not a date/],
    ['date:>9999-12-31', '>9999-12-31', /Not a date/],
    ['date:2026-03..2026-01', '2026-03..2026-01', /Not a date/],
    ['date:>=2026-01 date:<2026-03', 'date:<2026-03', /one date/],
    ['is:constructor', 'constructor', /no state/],
    ['kind:constructor', 'constructor', /income, spending or transfer/],
    ['is:pending is:cleared', 'is:cleared', /contradicts/],
    ['has:file -has:file', '-has:file', /contradicts/],
    ['has:tag', 'tag', /Write has:file/],
    ['has:file,tag', 'tag', /Write has:file/],
    ['is:pending,flagged', 'is:pending,flagged', /one state at a time/],
    ['not:refund', 'not:refund', /opposite/],
    ['amount:50 ..100', 'amount:50 ..100', /without spaces/],
    ['amount:50 .. 100', 'amount:50 ..', /without spaces/],
    ['amount:50.. 100', 'amount:50.. 100', /without spaces/],
    ['date:2026-01 ..2026-03', 'date:2026-01 ..2026-03', /without spaces/],
    ['category :food', 'category :food', /without a space between/],
    ['Tag : trip', 'Tag :', /without a space between/],
    ['payee :"Cafe"', 'payee :"Cafe"', /without a space between/],
    ['amount :50', 'amount :50', /without a space between/],
    ['amount >50', 'amount >50', /without a space between/],
    ['date >= 2026-01', 'date >=', /without a space between/],
    ['amount:1 234', 'amount:1 234', /Write the amount without spaces/],
    ['amount:1 234.50', 'amount:1 234.50', /Write the amount without spaces/],
    ['amount:50 $100', 'amount:50 $100', /Write the amount without spaces/],
    ['date:2026-03 05', 'date:2026-03 05', /Write the date without spaces/],
    ['amount:50 to 100', 'amount:50 to', /a range without spaces/],
    ['amount:50 - $100', 'amount:50 -', /a range without spaces/],
    ['amount:50 -100', 'amount:50 -100', /a range without spaces/],
    ['amount:>50 and <100', 'amount:>50 and', /a range without spaces/],
    ['date:2026-01 - 2026-02', 'date:2026-01 -', /a range without spaces/],
    ['date:2026-01 – yesterday', 'date:2026-01 –', /a range without spaces/],
    ['date:last-month to this-month', 'date:last-month to', /a range without spaces/],
    ['amount:>50 <100', 'amount:>50 <100', /Write “amount” again/],
    ['date:>=2026-01 <2026-03', 'date:>=2026-01 <2026-03', /Write “date” again/],
    ['category:food , home', 'category:food ,', /a comma without a space/],
    ['category:food > other', 'category:food >', /in quotation marks/],
    ['(category:food)', '(category:food)', /a space before a field/],
    ['+category:food', '+category:food', /a space before a field/],
    ['--category:food', '--category:food', /a space before a field/],
    ['!category:food', '!category:food', /a space before a field/],
    ['(amount>50)', '(amount>50)', /a space before a field/],
    ['-kind:income,spending,transfer', '-kind:income,spending,transfer', /everything/],
  ])('says what is wrong with %s', (text, part, message) => {
    const problems = problemsOf(text);
    expect(problems[0]?.[0]).toBe(part);
    expect(problems[0]?.[1]).toMatch(message);
    expect(problems).toHaveLength(1);
  });

  it('keeps what it understands beside a problem, and says all of them in order', () => {
    const { filter, problems } = read('is:pending category:foo amount:x');
    expect(filter).toEqual({ status: 'pending' });
    expect(problems.map(({ start }) => start)).toEqual([20, 31]);
  });

  it('refuses to name an account on the page of one', () => {
    const read = (text: string) => {
      const found = parseSearch(text, {
        names: searchNames(source),
        today: '2026-07-15',
        isOneAccount: true,
      });
      return [found.filter, found.problems.map(({ start, end }) => text.slice(start, end))];
    };
    expect(read('tea -account:savings')).toEqual([{ text: 'tea' }, ['-account:savings']]);
    expect(read('tea')).toEqual([{ text: 'tea' }, []]);
  });

  it('refuses more than fits in a URL', () => {
    const many = (count: number) =>
      `tag:${Array.from({ length: count }, (_, index) => `#${id(index)}`).join(',')}`;
    expect(filterOf(many(mostRecords)).tagIds).toHaveLength(mostRecords);
    expect(problemsOf(many(mostRecords + 1))[0]?.[1]).toMatch(/too many/);
    expect(problemsOf('a'.repeat(longestText + 1))[0]?.[1]).toMatch(/too long/);
  });

  it.each([
    'a',
    ' ',
    '"',
    '""',
    '“',
    '-',
    ',',
    ':',
    'a:',
    '>',
    'amount:1,',
    'amount:> ',
    'amount:$ ',
    'date:.',
    'category:a,',
    'category:"a",',
    'category:>',
    '=',
  ])('reads 10,000 characters of %j at once', (part) => {
    const text = part.repeat(10_000 / part.length);
    for (const long of [text, `amount:${text}`, `date:${text}`, `payee:${text}`]) {
      const start = performance.now();
      read(long);
      expect(performance.now() - start).toBeLessThan(250);
    }
  });
});

describe('printSearch', () => {
  it.each<[Filter, string]>([
    [{}, ''],
    [{ text: 'green tea', status: 'cleared' }, 'green tea is:cleared'],
    [{ text: 'note: buy' }, '"note: buy"'],
    [{ categoryIds: [id(11), id(12)] }, 'category:Groceries,"Food > Other"'],
    [{ categoryIds: [id(13)] }, 'category:"Food > Food"'],
    [{ accountIds: [id(2), id(3)] }, `account:Savings,#${id(3)}`],
    [{ payeeIds: [id(99)], noPayee: true }, `payee:#${id(99)},none`],
    [{ minAmount: 5001 }, 'amount:>50'],
    [{ minAmount: 5001, maxAmount: 9999 }, 'amount:>50 amount:<100'],
    [{ minAmount: 1250, maxAmount: 2000 }, 'amount:12.50..20'],
    [{ dates: { kind: 'fixed', from: '2026-04-01', to: '2026-06-30' } }, 'date:2026-q2'],
    [{ dates: { kind: 'since', from: '2026-03-05' } }, 'date:2026-03-05..today'],
    [{ dates: { kind: 'last-full', count: 3, unit: 'month' } }, 'date:last-3-months'],
    [{ kinds: ['expense'], countsAs: 'expense', direction: 'in' }, 'kind:spending is:refund'],
    [{ reviewed: false, inReports: true }, 'not:reviewed is:in-reports'],
  ])('writes %o', (filter, expected) => {
    expect(print(filter)).toBe(expected);
  });
});

/** The same numbers on every run. */
function randomFrom(seed: number) {
  let state = seed;
  const below = (count: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * count);
  };
  const pick = <Item>(items: readonly Item[]) => items[below(items.length)] as Item;
  const maybe = <Item>(make: () => Item) => (below(4) === 0 ? make() : undefined);
  const some = <Item>(items: readonly Item[]) => items.filter(() => below(4) === 0);
  return { below, pick, maybe, some };
}
type Random = ReturnType<typeof randomFrom>;

const pieces = [
  ...[
    'tea',
    'Épicerie',
    'かぎ',
    '😀',
    ' ',
    '  ',
    '"',
    '""',
    '“',
    '”',
    '-',
    ',',
    ':',
    '#',
    '=',
    '>',
    '(',
    '+',
    '!',
  ],
  ...['<', '..', '.', '5', '50', '2026', '-03', 'none', 'all', 'today', 'last-', 'month', id(11)],
  ...['category:', 'payee:', 'tag:', 'account:', 'amount:', 'date:', 'kind:', 'is:', 'not:'],
  ...['food', 'Food > Other', 'income', 'pending', 'refund', 'untagged', 'amount', 'note:', '\t'],
  ...['to ', ' - ', ' :', ' <', ' ,', ' 234'],
];
const junk = ({ below, pick }: Random, most: number) =>
  Array.from({ length: below(most) }, () => pick(pieces)).join('');

function randomFilter(random: Random): Filter {
  const { below, pick, maybe, some } = random;
  const day = () => `20${10 + below(80)}-0${1 + below(9)}-${10 + below(18)}`;
  const unit = () => pick(['month', 'quarter', 'year'] as const);
  const lists = (list: RecordList) => [...source[list].map((item) => item.id), id(900)];
  const records = () => ({
    accountIds: maybe(() => some(lists('accounts'))),
    categoryIds: maybe(() => some(lists('categories'))),
    ownCategoryIds: maybe(() => some(lists('categories'))),
    uncategorised: maybe(() => true),
    tagIds: maybe(() => some(lists('tags'))),
    untagged: maybe(() => pick([true, false])),
    payeeIds: maybe(() => some(lists('payees'))),
    noPayee: maybe(() => true),
  });
  const sizes = [below(3) ? below(20_000) : 100 * below(200) + 1, 100 * below(300) + 99];
  const [min = 0, max = 0] = sizes.toSorted((a, b) => a - b);
  const dates = (): DateRangeSpec => {
    const [from = '', to = ''] = [day(), day()].toSorted();
    return pick<DateRangeSpec>([
      { kind: 'all' },
      { kind: 'since', from },
      { kind: 'fixed', from, to },
      { kind: 'fixed', from, to: from },
      { kind: 'fixed', from: '0001-01-01', to },
      { kind: 'fixed', from, to: '9999-12-31' },
      { kind: 'fixed', from: `${from.slice(0, 4)}-01-01`, to: `${from.slice(0, 4)}-12-31` },
      { kind: 'last-full', count: 1 + below(120), unit: unit() },
      { kind: 'recent', count: 1 + below(3), unit: unit() },
    ]);
  };
  return filterSchema.parse({
    ...records(),
    text: maybe(() => junk(random, 6)),
    except: maybe(records),
    exclude: maybe(() => some(['accounts', 'categories', 'tags', 'payees'])),
    dates: maybe(dates),
    minAmount: maybe(() => min),
    maxAmount: maybe(() => max),
    direction: maybe(() => pick(['in', 'out'])),
    status: maybe(() => pick(['pending', 'cleared'])),
    reviewed: maybe(() => pick([true, false])),
    flagged: maybe(() => pick([true, false])),
    hasFiles: maybe(() => pick([true, false])),
    kinds: maybe(() => some(['income', 'expense', 'transfer'])),
    countsAs: maybe(() => pick(['income', 'expense'])),
    inReports: maybe(() => pick([true, false])),
  });
}

describe('a search and its filter', () => {
  it('reads what it wrote as the same filter', () => {
    const random = randomFrom(1);
    for (let run = 0; run < 5000; run += 1) {
      const filter = randomFilter(random);
      const text = print(filter);
      const { filter: found, problems } = read(text);
      expect(problems, text).toEqual([]);
      expect(filterToParams(found), text).toEqual(filterToParams(filter));
    }
  });

  it('writes what it read of any text in a way that stays the same', () => {
    const random = randomFrom(2);
    for (let run = 0; run < 20_000; run += 1) {
      const text = junk(random, 14);
      const { filter, problems } = read(text);
      expect(filterSchema.safeParse(filter).success, text).toBe(true);
      expect(
        problems.every(({ start, end }) => 0 <= start && start <= end && end <= text.length),
        text,
      ).toBe(true);
      const once = print(filter);
      expect(filterOf(once), text).toEqual(filter);
      expect(print(filterOf(once)), text).toBe(once);
      // Nothing gets lost without a word about it.
      if (text.trim() && problems.length === 0) expect(once, text).not.toBe('');
    }
  });
});
