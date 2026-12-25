import { setOpeningBalance } from '../../server/lib/anchors.ts';
import { defaultExclusions, readCategoryTree } from '../../server/lib/category-tree.ts';
import {
  addDays,
  addMonths,
  daysInRange,
  periodOf,
  periodRange,
  periodsIn,
} from '../../shared/dates.ts';
import { newId } from '../../shared/ids.ts';
import { manualFields } from '../../shared/lists.ts';
import { allocate } from '../../shared/money.ts';
import { named } from '../../shared/names.ts';
import { addDefaultCategories } from '../default-categories.ts';
import {
  accounts,
  categories,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../schema/index.ts';
import type { SeedContext } from './index.ts';

type NewTransaction = typeof transactions.$inferInsert;
type AccountKey = keyof typeof accountList;
type Details = Partial<NewTransaction> & { tags?: string[] };

/** Every name, number and amount here is invented. */
const accountList = {
  everyday: { name: 'Everyday Chequing', type: 'chequing', institution: 'Copper Loon Bank' },
  bills: { name: 'Bills Chequing', type: 'chequing', institution: 'Copper Loon Bank' },
  savings: {
    name: 'Rainy Day Savings',
    type: 'savings',
    institution: 'Boreal Heron Credit Union',
  },
  cashback: {
    name: 'Cash Back Card',
    type: 'credit_card',
    institution: 'Copper Loon Bank',
    creditLimit: 1_200_000,
    interestRateBps: 1999,
    statementCloseDay: 28,
    paymentDueDay: 18,
  },
  travel: {
    name: 'Travel Card',
    type: 'credit_card',
    institution: 'Boreal Heron Credit Union',
    creditLimit: 800_000,
    interestRateBps: 2099,
    statementCloseDay: 28,
    paymentDueDay: 18,
  },
  dollars: {
    name: 'US Dollar Account',
    type: 'chequing',
    institution: 'Copper Loon Bank',
    currency: 'USD',
  },
  carLoan: {
    name: 'Car Loan',
    type: 'loan',
    institution: 'Copper Loon Bank',
    interestRateBps: 649,
  },
} satisfies Record<string, Omit<typeof accounts.$inferInsert, 'id'>>;

const openingBalances: Record<AccountKey, number> = {
  everyday: 684_000,
  bills: 522_000,
  savings: 1_450_000,
  cashback: -214_500,
  travel: -98_300,
  dollars: 164_000,
  carLoan: -2_380_000,
};

/** Category, account, how often a month, smallest and largest amount, and where. */
const habits: [string, AccountKey, number, number, number, string[]][] = [
  [
    'Groceries',
    'cashback',
    15,
    1500,
    14500,
    [
      'Gentle Turnip Grocer',
      'Copper Beet Market',
      'Striped Pumpkin Foods',
      'Purple Mitten Produce',
      'Flannel Loaf Bakery',
    ],
  ],
  [
    'Dining',
    'travel',
    12,
    1800,
    9500,
    [
      'The Walrus Ladle',
      'Lopsided Noodle House',
      'Tin Mitten Fish House',
      'Marble Radish Kitchen',
      'Taco Lantern',
      'Saffron Umbrella',
      'Brass Radish Pizzeria',
      'Wooden Parsnip Diner',
    ],
  ],
  [
    'Coffee and treats',
    'cashback',
    30,
    280,
    1350,
    [
      'Dapper Marmot Cafe',
      'Lopsided Teaspoon Coffee',
      'Flannel Crumpet Cafe',
      'Woolly Radish Ice Cream',
      'Sideways Kettle Espresso Bar',
    ],
  ],
  ['Delivery', 'travel', 6, 2200, 6500, ['Punctual Parsnip Meals', 'Hasty Walnut Delivery']],
  [
    'Beer, wine and spirits',
    'cashback',
    4,
    1400,
    7000,
    ['Drowsy Radish Wines', 'Sleepy Otter Brewing'],
  ],
  ['Transit', 'everyday', 42, 335, 335, ['Teal Acorn Transit']],
  [
    'Fuel',
    'cashback',
    4,
    4500,
    8800,
    ['Rusty Heron Gas Bar', 'Tin Moose Fuels', 'Yellow Turnip Fuel Stop'],
  ],
  ['Parking', 'cashback', 10, 200, 2400, ['Striped Curb Parking', 'Orange Pigeon Parkade']],
  ['Cabs and car share', 'travel', 5, 900, 3800, ['Plum Badger Cabs', 'Borrowed Badger Car Share']],
  ['Car upkeep', 'cashback', 0.4, 6000, 48000, ['Patient Walrus Auto Repair', 'Round Radish Tire']],
  ['Pharmacy', 'cashback', 5, 600, 5500, ['Tin Mitten Pharmacy', 'Plaid Thimble Drugs']],
  ['Teeth', 'travel', 0.3, 9000, 26000, ['Polished Walrus Dental']],
  ['Eyes', 'travel', 0.15, 9000, 38000, ['Square Walrus Optical']],
  [
    'Therapies',
    'travel',
    0.8,
    7000,
    12000,
    ['Bendy Heron Physiotherapy', 'Unhurried Heron Counselling'],
  ],
  ['School', 'cashback', 0.6, 1000, 9000, ['Marble Trombone School']],
  [
    'Clubs and lessons',
    'cashback',
    1.2,
    3000,
    14000,
    ['Brass Minnow Swim Club', 'Wobbly Trumpet Music'],
  ],
  [
    'Pets',
    'cashback',
    2.5,
    1500,
    9000,
    ['Polite Badger Pet Supply', 'Brave Trombone Animal Clinic'],
  ],
  [
    'Clothes and shoes',
    'travel',
    3.5,
    2500,
    18000,
    [
      'Crooked Thimble Clothing',
      'Woolly Teapot Outfitters',
      'Velvet Walrus Thrift',
      'Left Radish Shoes',
    ],
  ],
  [
    'Hair and skin',
    'travel',
    1.5,
    2500,
    11000,
    ['Tidy Porcupine Salon', 'Dapper Thistle Skin Care'],
  ],
  [
    'Everyday supplies',
    'cashback',
    6,
    500,
    5000,
    ['Useful Walnut Home Goods', 'Plaid Thimble Drugs'],
  ],
  ['Gadgets', 'travel', 0.3, 3000, 60000, ['Copper Parsnip Electronics']],
  ['Games and apps', 'travel', 2, 399, 2999, ['Pixel Trombone Games', 'Crumpled Teacup Apps']],
  [
    'Books and magazines',
    'travel',
    2,
    1200,
    4500,
    ['Inky Turnip Books', 'Patient Moose Magazines'],
  ],
  ['Hobbies', 'cashback', 2, 1500, 9000, ['Stubborn Badger Yarn', 'Lopsided Badger Pottery']],
  [
    'Nights out',
    'travel',
    3,
    1500,
    12000,
    ['Crimson Teapot Playhouse', 'Velvet Pigeon Cinema', 'The Velvet Turnip'],
  ],
  ['Camping', 'cashback', 0.4, 2500, 16000, ['Mossy Trombone Campground']],
  ['Snow sports', 'cashback', 0.4, 4000, 18000, ['Frosty Trombone Ski Hill']],
  [
    'Furnishings',
    'travel',
    0.8,
    2500,
    40000,
    ['Sturdy Radish Furniture', 'Useful Walnut Home Goods'],
  ],
  ['Fixes and upkeep', 'cashback', 1.2, 1200, 22000, ['Bent Walnut Hardware']],
  ['Garden and snow', 'cashback', 0.7, 1200, 9000, ['Muddy Teacup Nursery']],
  ['Presents', 'travel', 1.5, 2000, 12000, ['Speckled Parsnip Gifts', 'Inky Turnip Books']],
  ['Donations', 'everyday', 0.4, 2000, 10000, ['Warm Teapot Shelter Society']],
];

/** Day of the month, category, account, amount, how far it varies, and who. */
const monthly: [number, string, AccountKey, number, number, string][] = [
  [1, 'Rent', 'bills', -218_000, 0, 'Brick Parsnip Rentals'],
  [3, 'Child care', 'bills', -26_000, 0, 'Tiny Walrus Child Care'],
  [5, 'Internet', 'bills', -8_475, 0, 'Tin Parsnip Internet'],
  [7, 'Mobile', 'cashback', -9_605, 0, 'Loonwave Mobile'],
  [8, 'Streaming', 'travel', -1_699, 0, 'Lantern Streaming'],
  [11, 'Streaming', 'travel', -1_199, 0, 'Humming Walnut Music'],
  [12, 'Power', 'bills', -8_400, 0.25, 'Humble Parsnip Hydro'],
  [14, 'Games and apps', 'travel', -399, 0, 'Drowsy Teapot Cloud Storage'],
  [15, 'Exercise', 'cashback', -5_900, 0, 'Iron Radish Gym'],
  [16, 'Home insurance', 'bills', -3_450, 0, 'Sensible Walrus Insurance'],
  [16, 'Car insurance', 'bills', -14_200, 0, 'Sensible Walrus Insurance'],
  [19, 'Heating', 'bills', -9_800, 0.15, 'Toasty Badger Gas Co-op'],
  [20, 'Benefits and credits', 'everyday', 31_000, 0, 'Family Benefit'],
  [21, 'Donations', 'cashback', -4_000, 0, 'Paper Lantern Food Shelf'],
  [22, 'Car loan interest', 'carLoan', -11_200, 0.05, 'Copper Loon Bank'],
  [28, 'Account fees', 'everyday', -1_695, 0, 'Copper Loon Bank'],
  [28, 'Savings interest', 'savings', 3_900, 0.2, 'Boreal Heron Credit Union'],
  [15, 'Pay', 'bills', 206_500, 0, 'Paper Canoe Clinic'],
  [28, 'Pay', 'bills', 206_500, 0, 'Paper Canoe Clinic'],
  [10, 'Side work', 'dollars', 38_000, 0.4, 'Plaid Heron Studio'],
  [17, 'Games and apps', 'dollars', -1_200, 0, 'Drifting Parsnip Web Hosting'],
];

/** How busy each month from January to December is for some categories. Each row averages 1. */
const seasons: Record<string, number[]> = {
  Heating: [2.1, 1.9, 1.5, 1, 0.6, 0.35, 0.3, 0.3, 0.4, 0.7, 1.2, 1.65],
  'Snow sports': [4, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 3],
  Camping: [0, 0, 0, 0, 1, 3, 4, 3, 1, 0, 0, 0],
  'Garden and snow': [1.5, 1.5, 1, 1, 2, 1.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1],
  School: [1, 1, 1, 1, 1, 0.5, 0, 1, 3, 1, 0.75, 0.75],
  Presents: [0.5, 1, 0.5, 0.5, 1, 1, 0.5, 0.5, 0.5, 0.5, 1, 4.5],
};
const season = (category: string, date: string) =>
  seasons[category]?.[Number(date.slice(5, 7)) - 1] ?? 1;

/** What goes up once a year: in which month and by how much. */
const raises: Record<string, { month: number; rate: number }> = {
  Rent: { month: 9, rate: 0.025 },
  Pay: { month: 4, rate: 0.03 },
};

/**
 * Receipts with several categories: shop, account, smallest and largest total, and the usual share
 * of each category in percent.
 */
const baskets: [string, AccountKey, number, number, [string, number][]][] = [
  [
    'Burly Parsnip Wholesale',
    'cashback',
    18_000,
    42_000,
    [
      ['Groceries', 60],
      ['Everyday supplies', 20],
      ['Furnishings', 20],
    ],
  ],
  [
    'Burly Parsnip Wholesale',
    'cashback',
    18_000,
    42_000,
    [
      ['Groceries', 75],
      ['Clothes and shoes', 25],
    ],
  ],
  [
    'Useful Walnut Home Goods',
    'travel',
    6_000,
    24_000,
    [
      ['Furnishings', 50],
      ['Everyday supplies', 30],
      ['Garden and snow', 20],
    ],
  ],
  [
    'Plaid Thimble Drugs',
    'cashback',
    3_000,
    11_000,
    [
      ['Pharmacy', 60],
      ['Everyday supplies', 25],
      ['Presents', 15],
    ],
  ],
];

/**
 * Purchases that nobody gave a sub-category: days before today, category, account, amount and payee.
 * Some categories have nothing else in those weeks, so that a period can have only such lines. These
 * payees sell several things anyway, so none of them loses its usual category.
 */
const unsorted: [number, string, AccountKey, number, string][] = [
  [3, 'Giving', 'cashback', 2_500, 'Inky Turnip Books'],
  [6, 'Food and drink', 'cashback', 3_150, 'Burly Parsnip Wholesale'],
  [38, 'Giving', 'cashback', 4_000, 'Inky Turnip Books'],
  [45, 'Kids and pets', 'travel', 2_875, 'Burly Parsnip Wholesale'],
  [97, 'Food and drink', 'cashback', 2_640, 'Burly Parsnip Wholesale'],
  [130, 'Trips', 'travel', 5_200, 'Dapper Marmot Cafe'],
  [161, 'Trips', 'travel', 3_900, 'Dapper Marmot Cafe'],
  [372, 'Giving', 'cashback', 3_500, 'Inky Turnip Books'],
  [402, 'Outdoors', 'cashback', 6_400, 'Useful Walnut Home Goods'],
];

/** Days before today, nights, account and tag. */
const trips: [number, number, AccountKey, string][] = [
  [41, 6, 'travel', 'Trip: Halifax'],
  [214, 4, 'dollars', 'Trip: Seattle'],
  [433, 9, 'travel', 'Trip: Gaspé'],
];
/** Each everyday tag with the categories it suits. */
const everydayTags: Record<string, string[]> = {
  'Home office': ['Everyday supplies', 'Gadgets', 'Books and magazines'],
  'Paid for a friend': ['Dining', 'Coffee and treats', 'Nights out'],
  'One-off': ['Car upkeep', 'Eyes', 'Teeth', 'Furnishings'],
  Birthdays: ['Presents', 'Dining'],
  Cottage: ['Camping', 'Fuel', 'Groceries'],
  Kids: ['School', 'Clubs and lessons', 'Clothes and shoes', 'Books and magazines'],
  'Shared costs': ['Groceries', 'Dining', 'Cabs and car share'],
};
const tagsFor = (category: string) =>
  Object.keys(everydayTags).filter((tag) => everydayTags[tag]?.includes(category));

/** Which fields count as set by the household, given what was filled in besides the usual. */
const setByHand = (values: Partial<NewTransaction>, tagNames: string[], hasOwnCategory: boolean) =>
  manualFields.filter((field) => {
    if (field === 'category') return hasOwnCategory;
    if (field === 'tags') return tagNames.length > 0;
    return field !== 'reviewed' && field !== 'payee' && Boolean(values[field]);
  });

/** The demo household: two pays, a rented home, a child, a car loan and a habit of eating out. */
export function seedBase({ db, today, random }: SeedContext) {
  const start = addMonths(periodRange(periodOf(today, 'month')).from, -24);
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const pick = <T>(items: readonly T[]): T => items[between(0, items.length - 1)] as T;
  const chance = (probability: number) => random() < probability;
  /** An amount as it is on a date, after the raises since the demo began, in whole dollars. */
  const raised = (category: string, amount: number, date: string) => {
    const raise = raises[category];
    if (!raise) return amount;
    const yearOf = (day: string) => Number(addMonths(day, 1 - raise.month).slice(0, 4));
    const times = yearOf(date) - yearOf(start);
    return Math.round((amount * (1 + raise.rate) ** times) / 100) * 100;
  };

  addDefaultCategories(db);
  const tree = readCategoryTree(db);
  const categoryIds = new Map(
    db
      .select()
      .from(categories)
      .all()
      .map((row) => [row.name, row.id]),
  );
  const categoryId = (name: string) => {
    const id = categoryIds.get(name);
    if (!id) throw new Error(`The default tree has no category "${name}"`);
    return id;
  };

  const accountIds = {} as Record<AccountKey, string>;
  for (const [index, [key, values]] of Object.entries(accountList).entries()) {
    const id = newId();
    accountIds[key as AccountKey] = id;
    db.insert(accounts)
      .values({ ...values, id, sortOrder: index })
      .run();
    setOpeningBalance(db, id, start, openingBalances[key as AccountKey]);
  }

  const tagIds = new Map<string, string>();
  for (const name of [...trips.map(([, , , tag]) => tag), ...Object.keys(everydayTags)]) {
    tagIds.set(name, db.insert(tags).values(named(name)).returning().get().id);
  }

  const payeesByName = new Map<string, { id: string; uses: Set<string> }>();
  const payeeId = (name: string, category: string | null) => {
    const payee = payeesByName.get(name) ?? { id: newId(), uses: new Set() };
    payeesByName.set(name, payee);
    if (category) payee.uses.add(category);
    return payee.id;
  };

  const rows: NewTransaction[] = [];
  const rowTags: (typeof transactionTags.$inferInsert)[] = [];
  const bankIds: (typeof transactionExternalIds.$inferInsert)[] = [];

  const tagRow = (transactionId: string, names: string[]) => {
    for (const name of names) rowTags.push({ transactionId, tagId: tagIds.get(name) ?? '' });
  };

  /** Records a transaction, unless it would be in the future. */
  function record(
    account: AccountKey,
    date: string,
    amount: number,
    payee: string,
    category: string | null,
    more: Details = {},
  ) {
    const { tags: names = [], ...values } = more;
    const code = between(1000, 9999);
    const isRecent = date > addDays(today, -14);
    const reviewed = category !== null && !isRecent && !chance(0.01);
    const isCard = account === 'cashback' || account === 'travel';
    if (date > today) return undefined;
    const id = newId();
    const accountId = accountIds[account];
    const own = category && categoryId(category);
    const isManual = category !== null && code % 3 === 0;
    const row = {
      id,
      accountId,
      date,
      amount,
      payeeId: payeeId(payee, category),
      originalDescription: `${payee.toUpperCase()} ${code}`,
      categoryId: own,
      categorySource: category === null ? null : isManual ? 'manual' : 'rule',
      manualFields: setByHand(values, names, isManual),
      status: isCard && date > addDays(today, -4) ? 'pending' : 'cleared',
      reviewed,
      ...defaultExclusions(tree, own),
      ...values,
    } satisfies NewTransaction;
    rows.push(row);
    tagRow(id, names);
    if (isCard) {
      const externalId = `DEMO${String(rows.length).padStart(6, '0')}`;
      bankIds.push({ accountId, source: 'file', externalId, transactionId: id });
    }
    return row;
  }

  /**
   * Records income or spending. An amount that happens to mirror one on another account in the same
   * week changes by a cent, because the app would suggest linking the two as a transfer.
   */
  function add(
    account: AccountKey,
    date: string,
    amount: number,
    payee: string,
    category: string | null,
    more: Details = {},
  ) {
    const [from, to] = [addDays(date, -7), addDays(date, 7)];
    const others = rows.filter(
      (row) => row.accountId !== accountIds[account] && row.date >= from && row.date <= to,
    );
    let own = amount;
    while (others.some((row) => row.amount === -own)) own -= 1;
    return record(account, date, own, payee, category, more);
  }

  const links: (typeof transfers.$inferInsert)[] = [];
  function move(
    [from, to]: [AccountKey, AccountKey],
    date: string,
    amount: number,
    { category = 'Transfers', received = amount } = {},
  ) {
    const arrival = addDays(date, 1);
    if (arrival > today) return;
    const out = record(from, date, -amount, accountList[to].name, category);
    const into = record(to, arrival, received, accountList[from].name, category);
    if (out && into) links.push({ outTransactionId: out.id, inTransactionId: into.id });
  }

  // Two moves between own accounts that nobody has linked yet, for the app to suggest.
  for (const [from, to, daysAgo, days, amount] of [
    ['everyday', 'savings', 9, 1, 40_000],
    ['savings', 'bills', 23, 2, 55_000],
  ] as const) {
    const sent = addDays(today, -daysAgo);
    record(from, sent, -amount, 'Online Transfer', null);
    record(to, addDays(sent, days), amount, 'Online Transfer', null);
  }

  // Two purchases that the household left out of its totals by hand.
  add('travel', addDays(today, -19), -18_640, 'Sturdy Radish Furniture', 'Furnishings', {
    excludeFromPlan: true,
    excludeFromReports: true,
    notes: 'Desk chair, paid back by work',
  });
  add('cashback', addDays(today, -52), -23_400, 'Bent Walnut Hardware', 'Fixes and upkeep', {
    excludeFromReports: true,
    notes: 'The landlord paid this back',
  });

  for (const [category, , , , , places] of habits) {
    for (const place of places) payeeId(place, category);
  }

  for (const [daysAgo, nights, account, tag] of trips) {
    const day = (night: number) => addDays(today, night - daysAgo);
    const pay = (night: number, low: number, high: number, payee: string, category: string) =>
      add(account, day(night), -between(low, high), payee, category, {
        tags: chance(0.2) ? [tag, 'Shared costs'] : [tag],
      });
    pay(-20, 18000, 52000, 'Paper Radish Airways', 'Fares and flights');
    pay(nights, 9000, 14000 * nights, 'Dozing Parsnip Inn', 'Places to stay');
    for (let night = 0; night <= nights; night++) {
      pay(night, 1200, 3000, 'Dapper Marmot Cafe', 'Food on the road');
      pay(night, 2500, 9500, 'Salty Thimble Kitchen', 'Food on the road');
      if (night % 2 === 0) pay(night, 1500, 8000, 'Wandering Teapot Tours', 'Sights and tours');
    }
  }

  let splits = 0;
  for (const month of periodsIn({ from: start, to: today }, 'month')) {
    const { from, to } = periodRange(month);
    const dayOf = (day: number) => addDays(from, day - 1);
    const lastDay = daysInRange({ from, to });

    // The payment is what was owed when the month began, but for the purchases in `unsorted`: they are
    // added later, so a small part of a card can stay unpaid.
    for (const card of ['cashback', 'travel'] as const) {
      const spent = rows
        .filter((row) => row.accountId === accountIds[card] && !row.parentId && row.date < from)
        .reduce((sum, row) => sum + row.amount, openingBalances[card]);
      move(['everyday', card], dayOf(18), -spent, { category: 'Card payment' });
    }
    move(['everyday', 'savings'], dayOf(16), 25_000);
    move(['bills', 'savings'], dayOf(17), 30_000);
    move(['bills', 'carLoan'], dayOf(22), 46_500);
    if (Number(month.slice(5)) % 4 === 0) {
      move(['everyday', 'dollars'], dayOf(9), 41_100, { received: 30_000 });
    }

    for (const [day, category, account, amount, spread, payee] of monthly) {
      add(
        account,
        dayOf(day),
        Math.round(
          raised(category, amount, dayOf(day)) *
            season(category, from) *
            (1 + (random() * 2 - 1) * spread),
        ),
        payee,
        category,
      );
    }

    for (const [category, account, perMonth, low, high, places] of habits) {
      const expected = perMonth * season(category, from);
      const times = Math.floor(expected) + (chance(expected % 1) ? 1 : 0);
      const fitting = tagsFor(category);
      // Tags are as common on what is bought once a month as on what is bought every day.
      const tagged = fitting.length > 0 ? Math.min(0.2, 0.3 / perMonth) : 0;
      for (let time = 0; time < times; time++) {
        const date = dayOf(between(1, lastDay));
        // Squaring makes small purchases more common than large ones.
        const amount = low + Math.round(random() ** 2 * (high - low));
        const place = pick(places);
        const row = add(account, date, -amount, place, chance(0.015) ? null : category, {
          tags: chance(tagged) ? [pick(fitting)] : [],
          flag: chance(0.005) ? 'orange' : null,
          notes: chance(0.01) ? 'Ask about the receipt' : null,
        });
        if (row && category === 'Clothes and shoes' && chance(0.3)) {
          const refund = chance(0.5) ? amount : Math.round(amount * 0.4);
          add(account, addDays(date, between(4, 15)), refund, place, category);
        }
      }
    }

    add('everyday', dayOf(between(1, 25)), -between(2000, 15000), 'Transfer to Robin', null);
    addSplit(dayOf(between(2, 12)), pick(baskets.slice(0, 2)));
    addSplit(dayOf(between(13, 27)), pick(baskets));
  }

  /** One receipt over several categories. A few parts have a note, a tag or an exclusion. */
  function addSplit(date: string, [shop, account, low, high, shares]: (typeof baskets)[number]) {
    const parent = add(account, date, -between(low, high), shop, null, { reviewed: true });
    if (!parent) return;
    const nth = splits++;
    const returned = nth % 8 === 2 ? between(900, 2_900) : 0;
    const weights = shares.map(([, share]) => between(share - 10, share + 10));
    const parts: [string, number, Partial<NewTransaction>, string[]][] = allocate(
      parent.amount - returned,
      weights,
    ).map((amount, index) => {
      const category = shares[index]?.[0] ?? '';
      const isLast = index === shares.length - 1;
      if (isLast && nth % 6 === 3) {
        const excluded = { excludeFromPlan: true, excludeFromReports: true };
        return [category, amount, { ...excluded, notes: 'Robin paid this back' }, []];
      }
      const notes = index === 0 && nth % 5 === 1 ? 'Stocking up for the month' : null;
      return [category, amount, { notes }, nth % 4 === 0 ? tagsFor(category).slice(0, 1) : []];
    });
    if (returned) {
      parts.push([shares.at(-1)?.[0] ?? '', returned, { notes: 'Brought one item back' }, []]);
    }
    for (const [category, amount, values, names] of parts) {
      const id = newId();
      const { accountId, status, reviewed } = parent;
      rows.push({
        id,
        parentId: parent.id,
        accountId,
        date,
        payeeId: payeeId(shop, category),
        status,
        reviewed,
        amount,
        categoryId: categoryId(category),
        categorySource: 'manual',
        manualFields: setByHand(values, names, true),
        ...values,
      });
      tagRow(id, names);
    }
  }

  for (let date = addDays(start, 4); date <= today; date = addDays(date, 14)) {
    add('everyday', date, raised('Pay', 268_400, date), 'Quiet Trombone Design Studio', 'Pay');
  }

  for (const [daysAgo, category, account, amount, payee] of unsorted) {
    add(account, addDays(today, -daysAgo), -amount, payee, category);
  }

  // SQLite limits the number of values in one statement.
  const chunks = <T>(items: T[]) =>
    Array.from({ length: Math.ceil(items.length / 500) }, (_, i) =>
      items.slice(i * 500, (i + 1) * 500),
    );
  // A payee that is used for several things has no usual category.
  const payeeRows = [...payeesByName].map(([name, { id, uses }]) => {
    const [only] = uses;
    const defaultCategoryId = only && uses.size === 1 ? categoryId(only) : null;
    return { ...named(name), id, defaultCategoryId };
  });
  db.insert(payees).values(payeeRows).run();
  for (const chunk of chunks(rows)) db.insert(transactions).values(chunk).run();
  for (const chunk of chunks(rowTags)) db.insert(transactionTags).values(chunk).run();
  for (const chunk of chunks(bankIds)) db.insert(transactionExternalIds).values(chunk).run();
  for (const chunk of chunks(links)) db.insert(transfers).values(chunk).run();
}
