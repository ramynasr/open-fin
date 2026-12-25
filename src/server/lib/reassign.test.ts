import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../db/client.ts';
import {
  categories,
  importBatches,
  payeeAliases,
  payees,
  plannedItems,
  recurringDismissals,
  recurringOccurrences,
  recurringSeries,
  rules,
  savedFilters,
  savedReports,
  tags,
  trackers,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import {
  forgetAccount,
  reassignCategory,
  reassignPayee,
  reassignTag,
  renamePayeeInRules,
} from './reassign.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
} from './testing.ts';
import { updateTransactions } from './transactions.ts';

let db: Db;
let accountId: string;
beforeEach(() => {
  db = createTestDb();
  accountId = addAccount(db).id;
});
const read = (id: string) => db.select().from(transactions).where(eq(transactions.id, id)).get();
const tagsOf = (id: string) =>
  db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map((row) => row.tagId);

describe('a category', () => {
  let old: string;
  let next: string;
  beforeEach(() => {
    old = addCategory(db, 'Takeout').id;
    next = addCategory(db, 'Dining').id;
  });

  it('moves on every row, deleted ones and parts included, and keeps who chose it', () => {
    const byHand = addTransaction(db, { accountId, amount: -1, categoryId: old }, 'manual');
    const byRule = addTransaction(db, { accountId, amount: -2, categoryId: old }, 'rule');
    const split = addTransaction(db, {
      accountId,
      amount: -3,
      parts: [{ amount: -3, categoryId: old }],
    });
    updateTransactions(db, [byRule.id], { deletedAt: '2026-03-11T00:00:00Z' }, 'manual');

    expect(reassignCategory(db, old, next).toSorted()).toEqual(
      [byHand.id, byRule.id, split.id].toSorted(),
    );
    expect(read(byHand.id)).toMatchObject({
      categoryId: next,
      categorySource: 'manual',
      manualFields: ['category'],
    });
    expect(read(byRule.id)).toMatchObject({
      categoryId: next,
      categorySource: 'rule',
      manualFields: [],
    });
    db.delete(categories).where(eq(categories.id, old)).run();
  });

  it('sets the exclusions that come with a transfer category', () => {
    const { id } = addTransaction(db, { accountId, amount: -1, categoryId: old });
    const transfer = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
    reassignCategory(db, old, transfer);
    expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: true });
    reassignCategory(db, transfer, next);
    expect(read(id)).toMatchObject({ excludeFromPlan: false, excludeFromReports: false });
  });

  it('is replaced wherever its id is stored', () => {
    const target = 500;
    const startMonth = '2026-01';
    db.insert(payees).values({ name: 'P', nameKey: 'p', defaultCategoryId: old }).run();
    db.insert(plannedItems).values({ categoryId: old, target, startMonth }).run();
    db.insert(recurringSeries)
      .values({
        name: 'S',
        kind: 'bill',
        amount: -1,
        accountId,
        categoryId: old,
        schedule: { every: 'once' },
        startDate: '2026-01-01',
      })
      .run();
    db.insert(rules)
      .values({ name: 'R', conditions: {}, actions: { categoryId: old, reviewed: true } })
      .run();
    db.insert(trackers)
      .values({ name: 'T', kind: 'category', itemIds: [old, next] })
      .run();
    db.insert(savedFilters)
      .values({ name: 'F', filter: { categoryIds: [old], text: 'x' } })
      .run();
    db.insert(savedReports)
      .values({ name: 'R', config: { filters: { categoryIds: ['other', old] } } })
      .run();
    db.insert(importBatches)
      .values({ source: 'file', status: 'preview', preview: [{ categoryId: old }] })
      .run();

    reassignCategory(db, old, next);
    expect(db.select().from(payees).get()?.defaultCategoryId).toBe(next);
    expect(db.select().from(plannedItems).get()?.categoryId).toBe(next);
    expect(db.select().from(recurringSeries).get()?.categoryId).toBe(next);
    expect(db.select().from(rules).get()?.actions).toEqual({ categoryId: next, reviewed: true });
    expect(db.select().from(trackers).get()?.itemIds, 'each id once').toEqual([next]);
    expect(db.select().from(savedFilters).get()?.filter).toEqual({
      categoryIds: [next],
      text: 'x',
    });
    expect(db.select().from(savedReports).get()?.config).toEqual({
      filters: { categoryIds: ['other', next] },
    });
    expect(db.select().from(importBatches).get()?.preview).toEqual([{ categoryId: next }]);
    db.delete(categories).where(eq(categories.id, old)).run();
  });

  it('can be taken away without another in its place', () => {
    const { id } = addTransaction(db, { accountId, amount: -1, categoryId: old }, 'rule');
    db.insert(rules)
      .values({ name: 'R', conditions: {}, actions: { categoryId: old, reviewed: true } })
      .run();
    const both = { categoryIds: [old, next] };
    db.insert(savedFilters).values({ name: 'Both', filter: both, position: 0 }).run();
    db.insert(savedFilters)
      .values({ name: 'Only', filter: { categoryIds: [old] }, position: 1 })
      .run();
    reassignCategory(db, old, null);
    expect(read(id)?.categoryId).toBeNull();
    expect(db.select().from(rules).get()?.actions).toEqual({ reviewed: true });
    const filters = db.select().from(savedFilters).orderBy(savedFilters.position).all();
    // An empty list would be no filter at all, and show everything.
    expect(filters.map((row) => row.filter)).toEqual([
      { categoryIds: [next] },
      { categoryIds: [old] },
    ]);
    db.delete(categories).where(eq(categories.id, old)).run();
  });

  it('gives a filter about the category itself nothing of what was under it', () => {
    const under = addCategory(db, 'Under', { parentId: old }).id;
    const filter = { categoryIds: [old], ownCategoryIds: [old] };
    const save = (name: string, position: number) =>
      db.insert(savedFilters).values({ name, filter, position }).run();
    save('Moved', 0);
    reassignCategory(db, old, next, [under]);
    save('Dropped', 1);
    reassignCategory(db, old, null, [under]);
    const saved = db.select().from(savedFilters).orderBy(savedFilters.position).all();
    expect(saved.map((row) => row.filter)).toEqual([
      { categoryIds: [next, under], ownCategoryIds: [next] },
      { categoryIds: [under], ownCategoryIds: [old] },
    ]);
  });

  it('is followed in what a filter leaves out', () => {
    const filter = { text: 'x', except: { categoryIds: [old] } };
    db.insert(savedFilters).values({ name: 'F', filter }).run();
    const saved = () => db.select().from(savedFilters).get()?.filter;
    reassignCategory(db, old, next);
    expect(saved()).toEqual({ text: 'x', except: { categoryIds: [next] } });
    reassignCategory(db, next, null);
    expect(saved(), 'and then leaves out nothing').toEqual({
      text: 'x',
      except: { categoryIds: [next] },
    });
  });

  it('stays in a tracker when nothing takes its place, beside what was under it', () => {
    const add = (name: string, itemIds: string[]) =>
      db.insert(trackers).values({ name, kind: 'category', itemIds }).returning().get().id;
    const [both, only] = [add('Both', [old, next]), add('Only', [old])];
    const itemsOf = (id: string) =>
      db.select().from(trackers).where(eq(trackers.id, id)).get()?.itemIds;
    const part = addCategory(db, 'Part', { parentId: old }).id;
    reassignCategory(db, old, null, [part]);
    expect(itemsOf(both)).toEqual([old, part, next]);
    expect(itemsOf(only)).toEqual([old, part]);
  });

  it('leaves nothing behind that would stop a rule from choosing another', () => {
    const values = { accountId, amount: -1, categoryId: old, notes: 'Mine' };
    const { id } = addTransaction(db, values, 'manual');
    reassignCategory(db, old, null);
    expect(read(id)).toMatchObject({ categorySource: null, manualFields: ['notes'] });
    updateTransactions(db, [id], { categoryId: next }, 'rule');
    expect(read(id)).toMatchObject({ categoryId: next, categorySource: 'rule' });
  });

  it('must be replaced while the plan uses it', () => {
    db.insert(plannedItems).values({ categoryId: old, target: 1, startMonth: '2026-01' }).run();
    const { id } = addTransaction(db, { accountId, amount: -1, categoryId: old });
    expect(() => reassignCategory(db, old, null)).toThrow(/plan/);
    expect(read(id)?.categoryId, 'nothing changed').toBe(old);
  });
});

it('moves a payee with its aliases, and keeps who chose it', () => {
  const [old, next] = [addPayee(db, 'Grocer 042').id, addPayee(db, 'Grocer').id];
  const { id } = addTransaction(db, { accountId, amount: -1, payeeId: old }, 'manual');
  db.insert(payeeAliases).values({ payeeId: old, match: 'exact', pattern: 'GROCER' }).run();
  db.insert(trackers)
    .values({ name: 'T', kind: 'payee', itemIds: [old] })
    .run();
  expect(reassignPayee(db, old, next)).toEqual([id]);
  expect(read(id)).toMatchObject({ payeeId: next, manualFields: ['payee'] });
  expect(db.select().from(payeeAliases).get()?.payeeId).toBe(next);
  expect(db.select().from(trackers).get()?.itemIds).toEqual([next]);
  db.delete(payees).where(eq(payees.id, old)).run();
});

it('leaves nothing behind that would stop a rule from choosing another payee', () => {
  const [old, next] = [addPayee(db, 'Grocer 042').id, addPayee(db, 'Grocer').id];
  const values = { accountId, amount: -1, payeeId: old, notes: 'Mine' };
  const { id } = addTransaction(db, values, 'manual');
  expect(reassignPayee(db, old, null)).toEqual([id]);
  expect(read(id)).toMatchObject({ payeeId: null, manualFields: ['notes'] });
  updateTransactions(db, [id], { payeeId: next }, 'rule');
  expect(read(id)?.payeeId).toBe(next);
});

it('follows a payee in rules, which know it by its name', () => {
  const [old, next] = [addPayee(db, 'Épicerie 042').id, addPayee(db, 'Épicerie').id];
  const add = (payeeName: string) =>
    db
      .insert(rules)
      .values({ name: 'R', conditions: {}, actions: { payeeName, reviewed: true } })
      .returning()
      .get().id;
  const actionsOf = (id: string) => db.select().from(rules).where(eq(rules.id, id)).get()?.actions;
  const [mine, other] = [add('ÉPICERIE 042'), add('Bakery')];
  reassignPayee(db, old, next);
  expect(actionsOf(mine)).toEqual({ payeeName: 'Épicerie', reviewed: true });
  reassignPayee(db, next, null);
  expect(actionsOf(mine), 'or the rule would bring the payee back').toEqual({ reviewed: true });
  expect(actionsOf(other)).toEqual({ payeeName: 'Bakery', reviewed: true });
});

it('keeps the name of a merged payee as another spelling of the one that stays', () => {
  const [old, next, last] = ['Grocer 042', 'Grocer', 'The Grocer'].map((name) =>
    addPayee(db, name),
  );
  const aliases = () =>
    db
      .select()
      .from(payeeAliases)
      .all()
      .map(({ match, pattern, payeeId }) => [match, pattern, payeeId]);
  if (!old || !next || !last) throw new Error('No payees');
  reassignPayee(db, old.id, next.id);
  expect(aliases()).toEqual([['exact', 'grocer 042', next.id]]);
  reassignPayee(db, next.id, last.id);
  reassignPayee(db, last.id, null);
  expect(aliases()).toEqual([
    ['exact', 'grocer 042', last.id],
    ['exact', 'grocer', last.id],
  ]);
});

it.each([
  ['category', addCategory, reassignCategory],
  ['payee', addPayee, reassignPayee],
  ['tag', addTag, reassignTag],
])('moves and drops a %s that a report with broken JSON still names', (_, add, reassign) => {
  const [old, next] = [add(db, 'Old').id, add(db, 'Next').id];
  const broken = (id: string) => `{"filter":{"ids":["${id}"`;
  const names = (id: string) => [
    { name: 'Broken', config: sql.raw(`'${broken(id)}'`) },
    { name: 'Whole', config: { ids: [id] } },
  ];
  const stored = () =>
    db.select({ config: sql`config` }).from(savedReports).orderBy(savedReports.name).all();
  db.insert(savedReports).values(names(old)).run();
  reassign(db, old, next);
  expect(stored().map(({ config }) => config)).toEqual([broken(old), `{"ids":["${next}"]}`]);
  db.delete(savedReports).run();
  db.insert(savedReports).values(names(next)).run();
  reassign(db, next, null);
  expect(stored()[0]?.config).toBe(broken(next));
});

it('follows a payee in rules that look for exactly that one', () => {
  const [old, next] = [addPayee(db, 'Grocer 042').id, addPayee(db, 'Grocer').id];
  const add = (field: 'payee' | 'original', match: 'exact' | 'contains') => {
    const payee = { field, match, groups: [['grocer 042'], ['Bakery']] };
    const values = { name: 'R', conditions: { payee }, actions: { reviewed: true } };
    return db.insert(rules).values(values).returning().get().id;
  };
  const groupsOf = (id: string) =>
    db.select().from(rules).where(eq(rules.id, id)).get()?.conditions.payee?.groups;
  const [mine, words, bankText] = [
    add('payee', 'exact'),
    add('payee', 'contains'),
    add('original', 'exact'),
  ];
  // A rule that nobody can read is in nobody's way.
  db.run(sql`insert into rules (id, name, conditions, actions, created_at, updated_at)
    values ('broken', 'R', '{', 'null', '', '')`);
  reassignPayee(db, old, next);
  // The bank goes on sending the old name.
  expect(groupsOf(mine)).toEqual([['grocer 042'], ['Bakery'], ['Grocer']]);
  for (const id of [words, bankText]) expect(groupsOf(id)).toEqual([['grocer 042'], ['Bakery']]);
  reassignPayee(db, next, null);
  expect(groupsOf(mine), 'the next import may bring the name again').toEqual([
    ['grocer 042'],
    ['Bakery'],
    ['Grocer'],
  ]);
  db.delete(rules).run();
});

it('finds the name in a rule as the rule finds the payee, and keeps the rule readable', () => {
  const look = (groups: string[][]) => ({
    payee: { field: 'payee' as const, match: 'exact' as const, groups },
  });
  const add = (conditions: object) =>
    db
      .insert(rules)
      .values({ name: 'R', conditions, actions: { reviewed: true } })
      .returning()
      .get().id;
  const groupsOf = (id: string) =>
    db.select().from(rules).where(eq(rules.id, id)).get()?.conditions.payee?.groups;
  const others = Array.from({ length: 49 }, (_, index) => [`Shop ${index}`]);
  const [plain, full] = [add(look([['cafe lune']])), add(look([...others, ['CAFE LUNE']]))];
  renamePayeeInRules(db, 'Café Lune', 'Moon');
  expect(groupsOf(plain)).toEqual([['cafe lune'], ['Moon']]);
  expect(groupsOf(full), 'no room for both').toEqual([...others, ['Moon']]);
  renamePayeeInRules(db, 'Moon', 'MOON');
  expect(groupsOf(plain)).toEqual([['cafe lune'], ['Moon']]);
});

it('is not stopped by rules that nobody can read', () => {
  const [old, next] = [addCategory(db, 'Old').id, addCategory(db, 'New').id];
  const [oldTag, nextTag] = [addTag(db, 'a').id, addTag(db, 'b').id];
  const [shop, store] = [addPayee(db, 'Shop').id, addPayee(db, 'Store').id];
  const wrong = [
    '{"payee":{"field":"payee","match":"exact"}}',
    '{"payee":{"field":"payee","match":"exact","groups":[[5]]}}',
    '{"payee":"exact"}',
    'null',
    '[]',
  ];
  const broken = [`{"categoryId":"${old}"`, `{"addTagIds":["${oldTag}"`, `["${shop}`];
  const add = (id: string, conditions: string, actions: string) =>
    db.run(sql`insert into rules (id, name, conditions, actions, created_at, updated_at)
      values (${id}, 'R', ${conditions}, ${actions}, '', '')`);
  for (const [index, conditions] of wrong.entries()) {
    add(`wrong ${index}`, conditions, '{"payeeName":"Shop"}');
  }
  for (const [index, actions] of broken.entries()) add(`broken ${index}`, '{}', actions);
  reassignCategory(db, old, next);
  reassignTag(db, oldTag, nextTag);
  reassignPayee(db, shop, store);
  const stored = db.all<{ conditions: string; actions: string }>(
    sql`select conditions, actions from rules order by id`,
  );
  expect(stored.map(({ actions }) => actions)).toEqual([
    ...broken,
    ...wrong.map(() => '{"payeeName":"Store"}'),
  ]);
  expect(stored.slice(broken.length).map(({ conditions }) => conditions)).toEqual(wrong);
});

it('moves a tag, also where both were present', () => {
  const [old, next] = [addTag(db, 'Trip').id, addTag(db, 'Travel').id];
  const one = addTransaction(db, { accountId, amount: -1, tagIds: [old] }).id;
  const both = addTransaction(db, { accountId, amount: -2, tagIds: [old, next] }).id;
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { addTagIds: [old] } })
    .run();
  expect(reassignTag(db, old, next).toSorted()).toEqual([one, both].toSorted());
  expect([tagsOf(one), tagsOf(both)]).toEqual([[next], [next]]);
  expect(db.select().from(rules).get()?.actions).toEqual({ addTagIds: [next] });

  expect(reassignTag(db, next, null).toSorted()).toEqual([one, both].toSorted());
  expect(db.select().from(rules).get()?.actions).toEqual({ addTagIds: [] });
  db.delete(tags).run();
});

describe('an account', () => {
  it('goes from stored filters, and one about no other account finds nothing', () => {
    const other = addAccount(db).id;
    const save = (name: string, filter: Record<string, unknown>, position: number) =>
      db.insert(savedFilters).values({ name, filter, position }).run();
    save('Both', { accountIds: [accountId, other] }, 0);
    save('Only', { accountIds: [accountId], flagged: true }, 1);
    save('Not', { accountIds: [accountId, other], exclude: ['accounts'] }, 2);
    forgetAccount(db, accountId);
    const saved = db.select().from(savedFilters).orderBy(savedFilters.position).all();
    expect(saved.map((row) => row.filter)).toEqual([
      { accountIds: [other] },
      { accountIds: [accountId], flagged: true },
      { accountIds: [other], exclude: ['accounts'] },
    ]);
  });

  it('takes along what was dismissed about its payments, and nothing else', () => {
    const [payee, other] = [addPayee(db, 'Mossy Kettle').id, addAccount(db).id];
    const signatures = [accountId, other].flatMap((id) => [
      `${payee}:${id}:out:-1199`,
      `${payee}:${id}:in:any`,
    ]);
    db.delete(recurringDismissals).run();
    db.insert(recurringDismissals)
      .values(signatures.map((signature) => ({ signature })))
      .run();
    forgetAccount(db, accountId);
    const left = db.select().from(recurringDismissals).all();
    expect(left.map(({ signature }) => signature)).toEqual(signatures.slice(2));
  });
});

describe('a merge of what a filter leaves out into what it wants', () => {
  /** Merges `from` into `to` and gives the filter as it is stored after, in either table. */
  function afterMerge(
    list: 'categories' | 'payees' | 'tags',
    filter: (from: string, to: string) => Record<string, unknown>,
  ) {
    const add = { categories: addCategory, payees: addPayee, tags: addTag }[list];
    const merge = { categories: reassignCategory, payees: reassignPayee, tags: reassignTag }[list];
    const [from, to] = [add(db, 'From').id, add(db, 'To').id];
    db.delete(savedFilters).run();
    db.delete(savedReports).run();
    const stored = filter(from, to);
    db.insert(savedFilters).values({ name: 'F', filter: stored }).run();
    db.insert(savedReports)
      .values({ name: 'R', config: { type: 'net', filter: stored } })
      .run();
    merge(db, from, to);
    const found = db.select().from(savedFilters).get()?.filter;
    expect(db.select().from(savedReports).get()?.config).toEqual({ type: 'net', filter: found });
    db.delete({ categories, payees, tags }[list]).where(sql`id in (${from}, ${to})`).run();
    return { found, to };
  }

  it.each([
    ['categories', 'categoryIds'],
    ['payees', 'payeeIds'],
    ['tags', 'tagIds'],
  ] as const)('goes on finding what it wants: %s', (list, field) => {
    const simple = afterMerge(list, (from, to) => ({
      [field]: [to],
      except: { [field]: [from] },
    }));
    expect(simple.found).toEqual({ [field]: [simple.to] });
    // Whichever of the two goes, and with what else is left out in its place.
    const other = afterMerge(list, (from, to) => ({
      text: 'x',
      [field]: [from, 'a'],
      except: { [field]: [to, 'b'], accountIds: ['c'] },
    }));
    expect(other.found).toEqual({
      text: 'x',
      [field]: [other.to, 'a'],
      except: { [field]: ['b'], accountIds: ['c'] },
    });
    // Both leave out here, so there is nothing to choose between.
    const turned = afterMerge(list, (from, to) => ({
      [field]: [to],
      exclude: [list],
      except: { [field]: [from] },
    }));
    expect(turned.found).toEqual({
      [field]: [turned.to],
      exclude: [list],
      except: { [field]: [turned.to] },
    });
  });

  it('goes for a category without what is under it as well', () => {
    const own = afterMerge('categories', (from, to) => ({
      categoryIds: [to],
      except: { ownCategoryIds: [from] },
    }));
    expect(own.found).toEqual({ categoryIds: [own.to] });
    const whole = afterMerge('categories', (from, to) => ({
      ownCategoryIds: [to],
      except: { categoryIds: [from] },
    }));
    expect(whole.found).toEqual({ ownCategoryIds: [whole.to] });
  });

  it('keeps what the filter said before: only what is under a category', () => {
    const { found, to } = afterMerge('categories', (from, to) => ({
      categoryIds: [from, to],
      except: { ownCategoryIds: [to] },
    }));
    expect(found).toEqual({ categoryIds: [to], except: { ownCategoryIds: [to] } });
  });
});

it('names what can now pay the series that came to a payee, and nothing else of it', () => {
  const [from, to] = [addPayee(db, 'Brick Parsnip').id, addPayee(db, 'Brick Parsnip Inc').id];
  const series = db
    .insert(recurringSeries)
    .values({
      ...{ name: 'Rent', kind: 'bill', amount: -1, accountId, payeeId: from },
      ...{ schedule: { every: 'once' }, startDate: '2026-03-10' },
    })
    .returning()
    .get();
  const dates = { scheduledDate: '2026-03-10', dueDate: '2026-03-10' };
  db.insert(recurringOccurrences)
    .values({ seriesId: series.id, ...dates })
    .run();
  const add = (date: string, more = {}) =>
    addTransaction(db, { accountId, amount: -1, payeeId: to, date, ...more }).id;
  const near = [add('2026-02-28'), add('2026-03-20')];
  add('2026-02-27');
  add('2026-03-21');
  add('2026-03-10', { payeeId: null });
  add('2026-03-10', { deletedAt: '2026-03-10T00:00:00Z' });
  expect(reassignPayee(db, from, to).toSorted()).toEqual(near.toSorted());
  expect(reassignPayee(db, to, null)).toHaveLength(5);
});

it('keeps dismissed for a payee what was dismissed for the one it had', () => {
  const [from, to] = [addPayee(db, 'Toasty Badger').id, addPayee(db, 'Toasty Badger Gas').id];
  const add = (...signatures: string[]) =>
    db
      .insert(recurringDismissals)
      .values(signatures.map((signature) => ({ signature })))
      .run();
  const stored = () =>
    db
      .select()
      .from(recurringDismissals)
      .all()
      .map(({ signature }) => signature)
      .toSorted();
  // The second one is there for both.
  add(
    `${from}:${accountId}:out:any`,
    `${from}:${accountId}:out:-900`,
    `${to}:${accountId}:out:-900`,
  );
  reassignPayee(db, from, to);
  expect(stored()).toEqual([`${to}:${accountId}:out:-900`, `${to}:${accountId}:out:any`]);
  reassignPayee(db, to, null);
  expect(stored()).toEqual([]);
});
