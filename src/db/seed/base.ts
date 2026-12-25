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
    ['Corner Grocer', 'Maple Market', 'Green Basket Foods', 'Sunrise Produce', 'Old Mill Bakery'],
  ],
  [
    'Dining',
    'travel',
    12,
    1800,
    9500,
    [
      'The Copper Ladle',
      'Noodle Alley',
      'Harbour Fish House',
      'Juniper Table',
      'Taco Lantern',
      'Saffron Room',
      'Brick Oven Pizzeria',
      'Dockside Diner',
    ],
  ],
  [
    'Coffee and treats',
    'cashback',
    30,
    280,
    1350,
    [
      'Morning Kettle Cafe',
      'Third Street Coffee',
      'Butter and Crumb',
      'Snowdrift Ice Cream',
      'Bean Counter',
    ],
  ],
  ['Delivery', 'travel', 6, 2200, 6500, ['Doorstep Dinners', 'Quick Fork Delivery']],
  [
    'Beer, wine and spirits',
    'cashback',
    4,
    1400,
    7000,
    ['Cellar Door Wines', 'Sleepy Otter Brewing'],
  ],
  ['Transit', 'everyday', 42, 335, 335, ['Metro Transit Tap']],
  [
    'Fuel',
    'cashback',
    4,
    4500,
    8800,
    ['Junction Gas Bar', 'Highway 9 Fuels', 'Lakeside Fuel Stop'],
  ],
  ['Parking', 'cashback', 10, 200, 2400, ['City Parking Meters', 'Market Square Garage']],
  ['Cabs and car share', 'travel', 5, 900, 3800, ['Beacon Cabs', 'Neighbour Car Share']],
  ['Car upkeep', 'cashback', 0.4, 6000, 48000, ['Elm Street Auto Repair', 'Four Corners Tire']],
  ['Pharmacy', 'cashback', 5, 600, 5500, ['Wellspring Pharmacy', 'Parkdale Drug Mart']],
  ['Teeth', 'travel', 0.3, 9000, 26000, ['Bright Smile Dental']],
  ['Eyes', 'travel', 0.15, 9000, 38000, ['Clearview Optical']],
  ['Therapies', 'travel', 0.8, 7000, 12000, ['Balance Physiotherapy', 'Quiet Room Counselling']],
  ['School', 'cashback', 0.6, 1000, 9000, ['Willow Park School']],
  [
    'Clubs and lessons',
    'cashback',
    1.2,
    3000,
    14000,
    ['Riverside Swim Club', 'Little Maestros Music'],
  ],
  ['Pets', 'cashback', 2.5, 1500, 9000, ['Happy Tails Pet Supply', 'Cedar Animal Clinic']],
  [
    'Clothes and shoes',
    'travel',
    3.5,
    2500,
    18000,
    ['Thread and Needle', 'Northbound Outfitters', 'Second Spin Thrift', 'Sole Mates Shoes'],
  ],
  ['Hair and skin', 'travel', 1.5, 2500, 11000, ['Shear Delight Salon', 'Birch and Balm']],
  ['Everyday supplies', 'cashback', 6, 500, 5000, ['Handy Home Goods', 'Parkdale Drug Mart']],
  ['Gadgets', 'travel', 0.3, 3000, 60000, ['Circuit Shed']],
  ['Games and apps', 'travel', 2, 399, 2999, ['Pixel Arcade', 'App Parcel']],
  ['Books and magazines', 'travel', 2, 1200, 4500, ['Page Turner Books', 'The Paper Moose']],
  ['Hobbies', 'cashback', 2, 1500, 9000, ['Yarn and Yonder', 'Clay Corner Studio']],
  [
    'Nights out',
    'travel',
    3,
    1500,
    12000,
    ['Orpheum Playhouse', 'Lantern Cinema', 'The Blue Door'],
  ],
  ['Camping', 'cashback', 0.4, 2500, 16000, ['Pine Hollow Campground']],
  ['Snow sports', 'cashback', 0.4, 4000, 18000, ['Frostline Ski Hill']],
  ['Furnishings', 'travel', 0.8, 2500, 40000, ['Oak and Anchor Furniture', 'Handy Home Goods']],
  ['Fixes and upkeep', 'cashback', 1.2, 1200, 22000, ['Tack and Timber Hardware']],
  ['Garden and snow', 'cashback', 0.7, 1200, 9000, ['Green Thumb Nursery']],
  ['Presents', 'travel', 1.5, 2000, 12000, ['Ribbon and Bow Gifts', 'Page Turner Books']],
  ['Donations', 'everyday', 0.4, 2000, 10000, ['Harbour Shelter Society']],
];

/** Day of the month, category, account, amount, how far it varies, and who. */
const monthly: [number, string, AccountKey, number, number, string][] = [
  [1, 'Rent', 'bills', -218_000, 0, 'Maple Court Rentals'],
  [3, 'Child care', 'bills', -26_000, 0, 'Little Sprouts Child Care'],
  [5, 'Internet', 'bills', -8_475, 0, 'Northline Internet'],
  [7, 'Mobile', 'cashback', -9_605, 0, 'Loonwave Mobile'],
  [8, 'Streaming', 'travel', -1_699, 0, 'Lantern Streaming'],
  [11, 'Streaming', 'travel', -1_199, 0, 'Tunebox Music'],
  [12, 'Power', 'bills', -8_400, 0.25, 'Tri-River Hydro'],
  [14, 'Games and apps', 'travel', -399, 0, 'Stowaway Cloud Storage'],
  [15, 'Exercise', 'cashback', -5_900, 0, 'Iron Heron Gym'],
  [16, 'Home insurance', 'bills', -3_450, 0, 'Blue Canoe Insurance'],
  [16, 'Car insurance', 'bills', -14_200, 0, 'Blue Canoe Insurance'],
  [19, 'Heating', 'bills', -9_800, 0.5, 'Valley Gas Co-op'],
  [20, 'Benefits and credits', 'everyday', 31_000, 0, 'Family Benefit'],
  [21, 'Donations', 'cashback', -4_000, 0, 'Paper Lantern Food Shelf'],
  [22, 'Car loan interest', 'carLoan', -11_200, 0.05, 'Copper Loon Bank'],
  [28, 'Account fees', 'everyday', -1_695, 0, 'Copper Loon Bank'],
  [28, 'Savings interest', 'savings', 3_900, 0.2, 'Boreal Heron Credit Union'],
  [15, 'Pay', 'bills', 206_500, 0, 'Harbourview Clinic'],
  [28, 'Pay', 'bills', 206_500, 0, 'Harbourview Clinic'],
  [10, 'Side work', 'dollars', 38_000, 0.4, 'Blue Heron Studio'],
  [17, 'Games and apps', 'dollars', -1_200, 0, 'Cascade Web Hosting'],
];

/** Days before today, nights, account and tag. */
const trips: [number, number, AccountKey, string][] = [
  [41, 6, 'travel', 'Trip: Halifax'],
  [214, 4, 'dollars', 'Trip: Seattle'],
  [433, 9, 'travel', 'Trip: Gaspé'],
];
const everydayTags = [
  'Home office',
  'Paid for a friend',
  'One-off',
  'Birthdays',
  'Cottage',
  'Kids',
  'Shared costs',
];

/** The demo household: two pays, a rented home, a child, a car loan and a habit of eating out. */
export function seedBase({ db, today, random }: SeedContext) {
  const start = addMonths(periodRange(periodOf(today, 'month')).from, -24);
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const pick = <T>(items: readonly T[]): T => items[between(0, items.length - 1)] as T;
  const chance = (probability: number) => random() < probability;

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
  for (const name of [...trips.map(([, , , tag]) => tag), ...everydayTags]) {
    tagIds.set(name, db.insert(tags).values(named(name)).returning().get().id);
  }

  const payeeIds = new Map<string, string>();
  const payeeId = (name: string, category: string | null) => {
    let id = payeeIds.get(name);
    if (!id) {
      const defaultCategoryId = category && categoryId(category);
      id = db
        .insert(payees)
        .values({ ...named(name), defaultCategoryId })
        .returning()
        .get().id;
      payeeIds.set(name, id);
    }
    return id;
  };

  const rows: NewTransaction[] = [];
  const rowTags: (typeof transactionTags.$inferInsert)[] = [];
  const bankIds: (typeof transactionExternalIds.$inferInsert)[] = [];

  /** Records a transaction, unless it would be in the future. */
  function add(
    account: AccountKey,
    date: string,
    amount: number,
    payee: string,
    category: string | null,
    more: Partial<NewTransaction> & { tags?: string[] } = {},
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
      manualFields: manualFields.filter(
        (field) =>
          (field === 'category' && isManual) ||
          (field === 'tags' && names.length > 0) ||
          (field === 'notes' && values.notes),
      ),
      status: isCard && date > addDays(today, -4) ? 'pending' : 'cleared',
      reviewed,
      ...defaultExclusions(tree, own),
      ...values,
    } satisfies NewTransaction;
    rows.push(row);
    for (const name of names) {
      rowTags.push({ transactionId: id, tagId: tagIds.get(name) ?? '' });
    }
    if (isCard) {
      const externalId = `DEMO${String(rows.length).padStart(6, '0')}`;
      bankIds.push({ accountId, source: 'file', externalId, transactionId: id });
    }
    return row;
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
    const out = add(from, date, -amount, accountList[to].name, category);
    const into = add(to, arrival, received, accountList[from].name, category);
    if (out && into) links.push({ outTransactionId: out.id, inTransactionId: into.id });
  }

  for (const [category, , , , , places] of habits) {
    for (const place of places) payeeId(place, category);
  }

  for (const [daysAgo, nights, account, tag] of trips) {
    const day = (night: number) => addDays(today, night - daysAgo);
    const pay = (night: number, low: number, high: number, payee: string, category: string) =>
      add(account, day(night), -between(low, high), payee, category, {
        tags: chance(0.2) ? [tag, 'Shared costs'] : [tag],
      });
    pay(-20, 18000, 52000, 'Skylark Airways', 'Fares and flights');
    pay(nights, 9000, 14000 * nights, 'Tideline Inn', 'Places to stay');
    for (let night = 0; night <= nights; night++) {
      pay(night, 1200, 3000, 'Morning Kettle Cafe', 'Food on the road');
      pay(night, 2500, 9500, 'Lighthouse Kitchen', 'Food on the road');
      if (night % 2 === 0) pay(night, 1500, 8000, 'Coastal Walking Tours', 'Sights and tours');
    }
  }

  for (const month of periodsIn({ from: start, to: today }, 'month')) {
    const { from, to } = periodRange(month);
    const dayOf = (day: number) => addDays(from, day - 1);
    const lastDay = daysInRange({ from, to });

    // The cards are paid off in full, so the payment is what was owed when the month began.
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
        Math.round(amount * (1 + (random() * 2 - 1) * spread)),
        payee,
        category,
      );
    }

    for (const [category, account, perMonth, low, high, places] of habits) {
      const times = Math.floor(perMonth) + (chance(perMonth % 1) ? 1 : 0);
      for (let time = 0; time < times; time++) {
        const date = dayOf(between(1, lastDay));
        // Squaring makes small purchases more common than large ones.
        const amount = low + Math.round(random() ** 2 * (high - low));
        const row = add(account, date, -amount, pick(places), chance(0.015) ? null : category, {
          tags: chance(0.03) ? [pick(everydayTags)] : [],
          flag: chance(0.005) ? 'orange' : null,
          notes: chance(0.01) ? 'Ask about the receipt' : null,
        });
        if (row && category === 'Clothes and shoes' && chance(0.3)) {
          const refund = chance(0.5) ? amount : Math.round(amount * 0.4);
          add(account, addDays(date, between(4, 15)), refund, 'Thread and Needle', category);
        }
      }
    }

    add('everyday', dayOf(between(1, 25)), -between(2000, 15000), 'e-Transfer to Robin', null);
    addSplit(dayOf(between(2, 12)), between(18000, 42000));
    addSplit(dayOf(between(13, 27)), between(18000, 42000));
  }

  /** One trip to the warehouse store covers three categories. */
  function addSplit(date: string, total: number) {
    const parent = add('cashback', date, -total, 'Harbour Wholesale Warehouse', null, {
      reviewed: true,
    });
    if (!parent) return;
    const amounts = allocate(-total, [between(50, 70), between(10, 25), between(10, 25)]);
    for (const [index, category] of ['Groceries', 'Everyday supplies', 'Furnishings'].entries()) {
      const { accountId, payeeId, status, reviewed } = parent;
      rows.push({
        id: newId(),
        parentId: parent.id,
        accountId,
        date,
        payeeId,
        status,
        reviewed,
        amount: amounts[index] ?? 0,
        categoryId: categoryId(category),
        categorySource: 'manual',
        manualFields: ['category'],
      });
    }
  }

  for (let date = addDays(start, 4); date <= today; date = addDays(date, 14)) {
    add('everyday', date, 268_400, 'Fernbrook Design Studio', 'Pay');
  }

  // SQLite limits the number of values in one statement.
  const chunks = <T>(items: T[]) =>
    Array.from({ length: Math.ceil(items.length / 500) }, (_, i) =>
      items.slice(i * 500, (i + 1) * 500),
    );
  for (const chunk of chunks(rows)) db.insert(transactions).values(chunk).run();
  for (const chunk of chunks(rowTags)) db.insert(transactionTags).values(chunk).run();
  for (const chunk of chunks(bankIds)) db.insert(transactionExternalIds).values(chunk).run();
  for (const chunk of chunks(links)) db.insert(transfers).values(chunk).run();
}
