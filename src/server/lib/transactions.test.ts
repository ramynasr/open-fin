import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database, Db } from '../../db/client.ts';
import {
  accounts,
  attachments,
  recurringOccurrences,
  recurringSeries,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../../db/schema/index.ts';
import { addAccount, addCategory, addPayee, addTag, createTestDb } from './testing.ts';
import {
  createTransaction,
  createTransactions,
  linkOccurrences,
  type NewPart,
  setParts,
  updateEach,
  updateTransactions,
} from './transactions.ts';

let db: Database;
let accountId: string;
let food: string;
let transfer: string;
beforeEach(() => {
  db = createTestDb();
  accountId = addAccount(db).id;
  food = addCategory(db, 'Food').id;
  transfer = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
});

afterEach(() => {
  vi.useRealTimers();
});

const base = () => ({ accountId, date: '2026-03-10', amount: -1000 });
const read = (id: string) => {
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) throw new Error('The row is gone');
  return row;
};
const partsOf = (id: string) =>
  db.select().from(transactions).where(eq(transactions.parentId, id)).all();
const tagsOf = (id: string) =>
  db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map((row) => row.tagId);
const excluded = { excludeFromPlan: true, excludeFromReports: true };
const counted = { excludeFromPlan: false, excludeFromReports: false };

describe('a split', () => {
  const parts = [{ amount: -700 }, { amount: -300 }];

  it('survives moving to another account and deleting the old one', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'import');
    const other = addAccount(db, { name: 'Other' }).id;
    updateTransactions(db, [id], { accountId: other, date: '2026-04-01' }, 'manual');
    db.delete(accounts).where(eq(accounts.id, accountId)).run();
    expect(read(id).accountId).toBe(other);
    expect(partsOf(id)).toMatchObject([
      { amount: -700, accountId: other, date: '2026-04-01' },
      { amount: -300, accountId: other, date: '2026-04-01' },
    ]);
  });

  it('must add up to its transaction', () => {
    const wrong = [{ amount: -700 }, { amount: -200 }];
    expect(() => createTransaction(db, { ...base(), parts: wrong }, 'manual')).toThrow(/add up/);
    expect(db.select().from(transactions).all(), 'nothing is left behind').toEqual([]);

    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    expect(() => setParts(db, id, wrong, 'manual')).toThrow(/add up/);
    expect(() => updateTransactions(db, [id], { amount: -900 }, 'manual')).toThrow(/split/);
    const [part] = partsOf(id);
    expect(() => updateTransactions(db, [part?.id ?? ''], { amount: 1 }, 'manual')).toThrow(
      /split/,
    );
  });

  it('can be replaced and undone', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    setParts(db, id, [{ amount: -1000, categoryId: food }], 'manual');
    expect(partsOf(id)).toMatchObject([{ amount: -1000, categoryId: food }]);
    setParts(db, id, [], 'manual');
    expect(partsOf(id)).toEqual([]);
  });

  it('keeps the parts that stay, with their links, when it is changed', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    const [first = '', second = ''] = partsOf(id).map((part) => part.id);
    const other = createTransaction(db, { ...base(), amount: 700 }, 'manual').id;
    db.insert(transfers).values({ outTransactionId: first, inTransactionId: other }).run();
    db.insert(attachments)
      .values({
        transactionId: first,
        fileName: 'a.pdf',
        mimeType: 'application/pdf',
        size: 1,
        storageKey: 'a',
      })
      .run();

    const changed = [
      { id: first, amount: -600, notes: 'Changed' },
      { amount: -400, categoryId: food },
    ];
    setParts(db, id, changed, 'manual');
    const now = partsOf(id);
    expect(now).toHaveLength(2);
    expect(now).toContainEqual(expect.objectContaining({ ...changed[0], manualFields: ['notes'] }));
    expect(now).toContainEqual(expect.objectContaining(changed[1]));
    expect(now.map((part) => part.id)).not.toContain(second);
    expect(db.select().from(transfers).all()).toHaveLength(1);
    expect(db.select().from(attachments).all()).toHaveLength(1);
  });

  it('has no parts that can be deleted alone, which would leave it short', () => {
    // @ts-expect-error Leave the part out of `setParts` instead.
    const part: NewPart = { amount: -700, deletedAt: '2026-03-11T00:00:00Z' };
    expect(part.amount).toBe(-700);
  });

  it('is not replaced when it is no longer what the change was made from', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    const { amount } = base();
    const seen = partsOf(id).map((part) => ({ id: part.id, amount: part.amount }));
    const [first, second] = seen.map((part) => part.id);
    const others = [{ id: first, amount: -600 }, { id: second, amount: -300 }, { amount: -100 }];
    // The order does not matter, only what is there.
    setParts(db, id, others, 'manual', { expected: { amount, parts: seen.toReversed() } });
    const now = partsOf(id);
    const twice = [...now.slice(1), ...now.slice(1, 2)];
    for (const expected of [
      ...[seen, [], now.slice(1), twice].map((parts) => ({ amount, parts })),
      { amount: amount - 1, parts: now },
    ]) {
      for (const wanted of [parts, []]) {
        expect(() => setParts(db, id, wanted, 'manual', { expected })).toThrow(/changed/);
      }
    }
    expect(partsOf(id)).toEqual(now);
    setParts(db, id, parts, 'import');
    expect(partsOf(id)).toHaveLength(2);
  });

  it('is added up exactly, also where numbers lose their last digit', () => {
    const most = Number.MAX_SAFE_INTEGER;
    const one = createTransaction(db, { ...base(), amount: 1 }, 'manual').id;
    for (const wrong of [
      [{ amount: most }, { amount: 1 }, { amount: 1 }, { amount: -most }],
      [{ amount: most + 1 }, { amount: -most }],
      [{ amount: 0.5 }, { amount: 0.5 }],
    ]) {
      expect(() => setParts(db, one, wrong, 'manual')).toThrow(/add up|whole/);
    }
    expect(partsOf(one)).toEqual([]);
    setParts(
      db,
      one,
      [{ amount: most }, { amount: 2 }, { amount: -most }, { amount: -1 }],
      'manual',
    );
    expect(partsOf(one)).toHaveLength(4);
  });

  it('refuses a part that is not its own, or is named twice', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    const stranger = createTransaction(db, base(), 'manual').id;
    const [part] = partsOf(id);
    const half = { id: part?.id ?? '', amount: -500 };
    expect(() => setParts(db, id, [{ id: stranger, amount: -1000 }], 'manual')).toThrow(/part/);
    expect(() => setParts(db, id, [half, half], 'manual')).toThrow(/part/);
    expect(partsOf(id)).toHaveLength(2);
  });

  describe('of a transfer', () => {
    it('drops the category and exclusions the whole transaction had', () => {
      const { id } = createTransaction(db, { ...base(), categoryId: transfer }, 'manual');
      const split = [
        { amount: -800, categoryId: transfer },
        { amount: -200, categoryId: food },
      ];
      setParts(db, id, split, 'manual');
      expect(read(id)).toMatchObject({
        categoryId: null,
        categorySource: null,
        manualFields: [],
        ...counted,
      });
      expect(partsOf(id)).toMatchObject([excluded, counted]);
      const created = createTransaction(
        db,
        { ...base(), categoryId: transfer, parts: split },
        'import',
      );
      expect(created).toMatchObject({ categoryId: null, ...counted });
    });

    it('keeps an exclusion that was set by hand', () => {
      const { id } = createTransaction(db, { ...base(), excludeFromPlan: true }, 'manual');
      updateTransactions(db, [id], { categoryId: transfer }, 'manual');
      setParts(db, id, parts, 'manual');
      expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
    });
  });

  it('has no category of its own: rules skip it and the owner is told', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'import');
    const change = { categoryId: transfer, notes: 'Seen' };
    updateTransactions(db, [id], change, 'rule');
    expect(read(id)).toMatchObject({ categoryId: null, notes: 'Seen', ...counted });
    expect(() => updateTransactions(db, [id], change, 'manual')).toThrow(/parts/);
    updateTransactions(db, [id], { categoryId: null, notes: 'Form' }, 'manual');
    expect(read(id).notes, 'an unchanged category is no change').toBe('Form');
  });

  it('takes what belongs to the whole transaction only on the parent', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    const [part] = partsOf(id);
    const change = () => updateTransactions(db, [part?.id ?? ''], { reviewed: true }, 'manual');
    expect(change).toThrow(/parent/);
  });
});

describe('transfer categories', () => {
  it('exclude a new transaction and each part that has one', () => {
    const { id } = createTransaction(
      db,
      {
        ...base(),
        parts: [
          { amount: -600, categoryId: transfer },
          { amount: -400, categoryId: food },
        ],
      },
      'import',
    );
    expect(partsOf(id)).toMatchObject([excluded, counted]);
    expect(createTransaction(db, { ...base(), categoryId: transfer }, 'rule')).toMatchObject(
      excluded,
    );
  });

  it('exclude a transaction moved into them and include it again when it leaves', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'import');
    updateTransactions(db, [id], { categoryId: transfer }, 'manual');
    expect(read(id)).toMatchObject(excluded);
    updateTransactions(db, [id], { categoryId: food }, 'manual');
    expect(read(id)).toMatchObject(counted);
  });

  it('count from a sub-category too', () => {
    const child = addCategory(db, 'Card payment', { parentId: transfer }).id;
    expect(createTransaction(db, { ...base(), categoryId: child }, 'import')).toMatchObject(
      excluded,
    );
  });

  it('give way to exclusions chosen on a new transaction', () => {
    const chosen = { categoryId: transfer, excludeFromReports: false };
    const { id } = createTransaction(db, { ...base(), ...chosen }, 'manual');
    expect(read(id)).toMatchObject({
      excludeFromPlan: true,
      excludeFromReports: false,
      manualFields: ['category', 'excludeFromReports'],
    });
    updateTransactions(db, [id], { categoryId: food }, 'manual');
    expect(read(id)).toMatchObject(counted);
  });

  it('take back only the exclusions they set', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'import');
    updateTransactions(db, [id], { excludeFromPlan: true }, 'manual');
    updateTransactions(db, [id], { categoryId: transfer }, 'manual');
    expect(read(id)).toMatchObject(excluded);
    updateTransactions(db, [id], { categoryId: food }, 'manual');
    expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });

    const byRule = { ...base(), categoryId: food, excludeFromReports: true };
    const other = createTransaction(db, byRule, 'rule').id;
    updateTransactions(db, [other], { categoryId: transfer }, 'manual');
    updateTransactions(db, [other], { categoryId: food }, 'manual');
    expect(read(other), 'a rule had excluded it').toMatchObject({
      excludeFromPlan: false,
      excludeFromReports: true,
    });
  });

  it('leave a transfer that was included by hand included in another one', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: transfer }, 'import');
    updateTransactions(db, [id], { excludeFromReports: false }, 'manual');
    const other = addCategory(db, 'Card payment', { parentId: transfer }).id;
    updateTransactions(db, [id], { categoryId: other }, 'manual');
    expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
  });

  it('exclude a transaction even when a form sends its other fields along', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'import');
    const form = { ...base(), ...counted, payeeId: null, notes: null, tagIds: [], reviewed: false };
    updateTransactions(db, [id], { ...form, categoryId: transfer }, 'manual');
    expect(read(id)).toMatchObject({ ...excluded, manualFields: ['category'] });
  });
});

describe('fields set by hand', () => {
  it('are remembered, with who chose the category', () => {
    const payeeId = addPayee(db, 'Shop').id;
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'rule');
    expect(read(id)).toMatchObject({ manualFields: [], categorySource: 'rule' });
    updateTransactions(db, [id], { payeeId, notes: 'Lunch' }, 'manual');
    updateTransactions(db, [id], { categoryId: null, excludeFromPlan: true }, 'manual');
    expect(read(id)).toMatchObject({
      manualFields: ['payee', 'category', 'notes', 'excludeFromPlan'],
      categorySource: 'manual',
    });
  });

  it('do not name a rule that leaves a transaction without a category', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'import');
    updateTransactions(db, [id], { categoryId: null }, 'rule');
    expect(read(id)).toMatchObject({ categoryId: null, categorySource: null, manualFields: [] });
    // The owner can choose to have none.
    updateTransactions(db, [id], { categoryId: food }, 'rule');
    updateTransactions(db, [id], { categoryId: null }, 'manual');
    expect(read(id)).toMatchObject({ categorySource: 'manual', manualFields: ['category'] });
  });

  it('are left alone by rules, unless the owner says otherwise', () => {
    const tag = addTag(db, 'Trip').id;
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'manual');
    const change = { categoryId: transfer, notes: 'Moved', addTagIds: [tag] };
    updateTransactions(db, [id], change, 'rule');
    expect(read(id)).toMatchObject({ categoryId: food, notes: 'Moved', ...counted });
    expect(tagsOf(id)).toEqual([tag]);

    updateTransactions(db, [id], change, 'rule', { overwriteManual: true });
    expect(read(id)).toMatchObject({
      categoryId: transfer,
      categorySource: 'rule',
      manualFields: [],
      ...excluded,
    });
  });

  it('still let a rule add a tag, but not take one away', () => {
    const [mine, theirs] = [addTag(db, 'Mine').id, addTag(db, 'Theirs').id];
    const { id } = createTransaction(db, { ...base(), tagIds: [mine] }, 'manual');
    updateTransactions(db, [id], { addTagIds: [theirs], removeTagIds: [mine] }, 'rule');
    updateTransactions(db, [id], { tagIds: [] }, 'rule');
    expect(tagsOf(id).toSorted()).toEqual([mine, theirs].toSorted());
    expect(read(id).manualFields).toEqual(['tags']);
  });

  it('take the source of a category from an import that knows it', () => {
    const draft = { ...base(), categoryId: food };
    const ruled = createTransaction(db, { ...draft, categorySource: 'rule' }, 'import');
    expect(ruled.categorySource).toBe('rule');
    const unknown = createTransaction(db, { ...draft, categorySource: null }, 'import');
    expect(unknown.categorySource).toBe('import');
  });

  it('include only what was filled in on a new transaction', () => {
    const { manualFields } = createTransaction(
      db,
      { ...base(), categoryId: null, notes: 'Cash', reviewed: true },
      'manual',
    );
    expect(manualFields).toEqual(['notes', 'reviewed']);
  });
});

it('replaces, adds and removes tags', () => {
  const [a, b, c] = ['A', 'B', 'C'].map((name) => addTag(db, name).id) as [string, string, string];
  const { id } = createTransaction(db, { ...base(), tagIds: [a] }, 'import');
  updateTransactions(db, [id], { addTagIds: [a, b], removeTagIds: [a] }, 'manual');
  expect(tagsOf(id)).toEqual([b]);
  updateTransactions(db, [id], { tagIds: [a, c] }, 'manual');
  expect(tagsOf(id).toSorted()).toEqual([a, c].toSorted());
});

it('reports the transactions it changed, naming the parent for a part', () => {
  const split = createTransaction(db, { ...base(), parts: [{ amount: -1000 }] }, 'import');
  const plain = createTransaction(db, base(), 'import');
  const ids = [plain.id, ...partsOf(split.id).map((part) => part.id)];
  expect(updateTransactions(db, ids, { categoryId: food }, 'manual').toSorted()).toEqual(
    [plain.id, split.id].toSorted(),
  );
  expect(updateTransactions(db, [plain.id], { categoryId: null }, 'rule'), 'nothing to do').toEqual(
    [],
  );
});

it('knows a transaction by several bank ids, each used once per account and source', () => {
  const externalIds = [
    { source: 'file', externalId: '42' },
    { source: 'provider', externalId: '42' },
  ];
  const { id } = createTransaction(db, { ...base(), externalIds }, 'import');
  expect(db.select().from(transactionExternalIds).all()).toMatchObject([
    { source: 'file', externalId: '42', transactionId: id, accountId },
    { source: 'provider', externalId: '42', transactionId: id, accountId },
  ]);
  const again = { ...base(), externalIds: externalIds.slice(0, 1) };
  expect(() => createTransaction(db, again, 'import')).toThrow(/UNIQUE/);
  expect(db.select().from(transactions).all()).toHaveLength(1);
});

describe('the day a pending transaction clears', () => {
  const pending = () => createTransaction(db, { ...base(), status: 'pending' }, 'import').id;
  const setStatus = (id: string, status: 'pending' | 'cleared', clearedAt?: string) =>
    updateTransactions(db, [id], { status, clearedAt }, 'import');
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 2, 12, 23) });
  });

  it('is today, unless the bank says when it posted', () => {
    const [one, other] = [pending(), pending()];
    expect(read(one).clearedAt).toBeNull();
    setStatus(one, 'cleared');
    setStatus(other, 'cleared', '2026-03-11');
    expect([read(one).clearedAt, read(other).clearedAt]).toEqual(['2026-03-12', '2026-03-11']);
  });

  it('stays when the status is changed and changed back, unless a new one is given', () => {
    const id = pending();
    setStatus(id, 'cleared', '2026-03-11');
    setStatus(id, 'pending');
    setStatus(id, 'cleared');
    expect(read(id).clearedAt).toBe('2026-03-11');
    setStatus(id, 'pending');
    setStatus(id, 'cleared', '2026-03-12');
    expect(read(id).clearedAt).toBe('2026-03-12');
  });

  it('is only known for a new transaction when it is given', () => {
    expect(createTransaction(db, base(), 'import').clearedAt).toBeNull();
    const posted = { ...base(), clearedAt: '2026-03-11' };
    expect(createTransaction(db, posted, 'import').clearedAt).toBe('2026-03-11');
  });
});

it('changes more transactions at once than SQLite takes parameters', () => {
  const { id } = createTransaction(db, base(), 'import');
  const ids = [...Array.from({ length: 40_000 }, (_, index) => `gone-${index}`), id];
  expect(updateTransactions(db, ids, { notes: 'Bulk' }, 'manual')).toEqual([id]);
});

describe('changing many at once', () => {
  /** What a change leaves behind and returns, or its error. The database stays as it was. */
  function tryOut(change: (tx: Db) => string[]) {
    const undo = new Error('undo');
    let outcome: unknown;
    try {
      db.transaction((tx) => {
        try {
          const changed = change(tx).toSorted();
          const rows = tx.select().from(transactions).orderBy(transactions.id).all();
          const { transactionId, tagId } = transactionTags;
          const tags = tx.select().from(transactionTags).orderBy(transactionId, tagId).all();
          outcome = { changed, rows: rows.map((row) => ({ ...row, updatedAt: null })), tags };
        } catch (error) {
          outcome = (error as Error).message;
        }
        throw undo;
      });
    } catch (error) {
      if (error !== undo) throw error;
    }
    return outcome;
  }

  // It takes about two seconds alone, and longer on a busy machine.
  it('does the same as changing them one by one', { timeout: 30_000 }, () => {
    let seed = 7;
    /** Whole numbers below `end`, the same in every run. */
    const random = (end: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % end;
    };
    const pick = <T>(values: readonly T[]) => values[random(values.length)] as T;
    const some = <T>(values: readonly T[]) => values.filter(() => random(3) === 0);
    const maybe = <T>(value: T) => (random(3) === 0 ? value : undefined);

    const tags = ['A', 'B', 'C', 'D'].map((name) => addTag(db, name).id);
    const payees = [null, addPayee(db, 'Shop').id, addPayee(db, 'Cafe').id];
    const categories = [null, food, transfer, addCategory(db, 'Card', { parentId: transfer }).id];
    const by = ['manual', 'rule', 'import'] as const;
    const own = () => ({
      categoryId: pick(categories),
      tagIds: some(tags),
      notes: pick([null, 'Lunch']),
      excludeFromPlan: maybe(random(2) === 0),
      excludeFromReports: maybe(random(2) === 0),
    });
    for (let index = 0; index < 60; index++) {
      const shared = { payeeId: pick(payees), reviewed: random(2) === 0 };
      const status = pick(['pending', 'cleared'] as const);
      const parts = random(3) === 0 ? [-700, -300].map((amount) => ({ ...own(), amount })) : [];
      const { categoryId, ...rest } = own();
      const values = { ...base(), ...rest, ...shared, status, parts };
      createTransaction(db, parts.length > 0 ? values : { ...values, categoryId }, pick(by));
    }

    let [refused, done] = [0, 0];
    for (let round = 0; round < 200; round++) {
      const all = db.select().from(transactions).all();
      const isForParts = random(2) === 0;
      const rows = all.filter((row) => !isForParts || row.parentId || random(4) === 0);
      const ids = rows.filter(() => random(3) > 0).map((row) => row.id);
      const changes = {
        categoryId: maybe(pick(categories)),
        notes: maybe(pick([null, 'Lunch', 'Dinner'])),
        tagIds: maybe(some(tags)),
        addTagIds: maybe(some(tags)),
        removeTagIds: maybe(some(tags)),
        excludeFromPlan: maybe(random(2) === 0),
        excludeFromReports: maybe(random(2) === 0),
        ...(!isForParts && {
          payeeId: maybe(pick(payees)),
          reviewed: maybe(random(2) === 0),
          status: maybe(pick(['pending', 'cleared'] as const)),
        }),
      };
      const options = pick([{}, { overwriteManual: true }, { keepProvenance: true }]);
      const args = [changes, pick(by), options] as const;

      const together = tryOut((tx) => updateTransactions(tx, ids, ...args));
      const apart = tryOut((tx) => [
        ...new Set(ids.flatMap((id) => updateTransactions(tx, [id], ...args))),
      ]);
      expect(together, `round ${round}: ${JSON.stringify(args)}`).toEqual(apart);
      if (typeof together === 'string') refused++;
      else {
        done++;
        // The next round starts from what this one left.
        updateTransactions(db, ids, ...args);
      }
    }
    expect(Math.min(refused, done), 'rounds that were refused, or went through').toBeGreaterThan(
      40,
    );
  });

  it('writes with a few statements, however many there are', () => {
    const tag = addTag(db, 'Trip').id;
    const ids = Array.from({ length: 50 }, () => createTransaction(db, base(), 'import').id);
    const prepare = vi.spyOn(db.$client, 'prepare');
    updateTransactions(db, ids, { notes: 'Bulk', addTagIds: [tag] }, 'manual');
    expect(prepare.mock.calls.length).toBeLessThan(12);
    expect(ids.map(tagsOf)).toEqual(ids.map(() => [tag]));
  });
});

it('adds many at once like one by one, or none of them', () => {
  const externalIds = [{ source: 'file', externalId: '1' }];
  const parts = [{ amount: -600, categoryId: food }, { amount: -400 }];
  const tagIds = [addTag(db, 'Trip').id];
  const rows = createTransactions(
    db,
    [
      { ...base(), categoryId: transfer },
      { ...base(), parts, tagIds },
      { ...base(), externalIds },
    ],
    'import',
  );
  expect(rows).toMatchObject([{ ...excluded, categorySource: 'import' }, counted, counted]);
  const [, split] = rows;
  expect(partsOf(split?.id ?? '')).toMatchObject(parts);
  expect(tagsOf(split?.id ?? '')).toEqual(tagIds);
  // The id is taken, so the first of the two is not added either.
  expect(() => createTransactions(db, [base(), { ...base(), externalIds }], 'import')).toThrow();
  expect(db.select().from(transactions).all()).toHaveLength(5);
});

it('adds more than fit in one statement as if they came one by one', () => {
  const trip = addTag(db, 'Trip').id;
  const list = Array.from({ length: 1203 }, (_, index) => ({
    ...{ ...base(), amount: -100 - index },
    ...(index % 3 === 0 && { categoryId: transfer, tagIds: [trip, trip] }),
    ...(index % 400 === 1 && { parts: [{ amount: -100 }, { amount: -index, tagIds: [trip] }] }),
    ...(index % 2 === 0 && { externalIds: [{ source: 'file', externalId: `${index}` }] }),
    ...(index % 5 === 0 && { notes: 'n', excludeFromPlan: false }),
  }));
  const plain = (rows: ReturnType<typeof read>[]) =>
    rows.map(({ id, createdAt, updatedAt, ...row }) => ({
      ...row,
      tags: tagsOf(id),
      parts: partsOf(id).map(({ amount, manualFields }) => ({ amount, manualFields })),
    }));
  for (const by of ['manual', 'import'] as const) {
    db = createTestDb();
    accountId = addAccount(db).id;
    transfer = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
    const tag = addTag(db, 'Trip').id;
    const own = list.map((item) => ({
      ...{ ...item, accountId },
      ...('tagIds' in item && { tagIds: [tag, tag] }),
      ...('categoryId' in item && { categoryId: transfer }),
      ...('parts' in item && {
        parts: item.parts?.map(({ amount }) => ({ amount, tagIds: [tag] })),
      }),
    }));
    const together = createTransactions(db, own, by);
    expect(together.map(({ amount }) => amount)).toEqual(own.map(({ amount }) => amount));
    const single = own.map(({ externalIds, ...item }) => createTransaction(db, item, by));
    expect(plain(together)).toEqual(plain(single));
    expect(db.select().from(transactionExternalIds).all()).toHaveLength(602);
    const known = together.find(({ amount }) => amount === -102 - 1000);
    const ids = db.select().from(transactionExternalIds).all();
    expect(ids.find(({ externalId }) => externalId === '1002')?.transactionId).toBe(known?.id);
  }

  // One that cannot be added, far down the list, takes all others with it.
  const count = db.select().from(transactions).all().length;
  const wrong = [...Array.from({ length: 1200 }, base), { ...base(), accountId: 'nobody' }];
  expect(() => createTransactions(db, wrong, 'import')).toThrow();
  expect(db.select().from(transactions).all()).toHaveLength(count);
});

it('marks what the owner chose before an import saved it, also when that was nothing', () => {
  const chosen = createTransaction(
    db,
    { ...base(), categoryId: transfer, manualFields: ['category', 'excludeFromPlan'] },
    'import',
  );
  expect(chosen).toMatchObject({
    ...{ categorySource: 'manual', manualFields: ['category', 'excludeFromPlan'] },
    derivedExclusions: ['excludeFromReports'],
  });
  const { id } = createTransaction(db, { ...base(), manualFields: ['category'] }, 'import');
  updateTransactions(db, [id], { categoryId: food, notes: 'x' }, 'rule');
  expect(read(id)).toMatchObject({ categoryId: null, categorySource: null, notes: 'x' });
});

it('gives each transaction changes of its own, as one after another would', () => {
  const trip = addTag(db, 'Trip').id;
  const make = () => [
    createTransaction(db, base(), 'import').id,
    createTransaction(db, { ...base(), notes: 'Mine', reviewed: true }, 'manual').id,
    createTransaction(db, { ...base(), categoryId: transfer }, 'import').id,
    createTransaction(db, { ...base(), parts: [{ amount: -400 }, { amount: -600 }] }, 'import').id,
    createTransaction(db, base(), 'import').id,
  ];
  const changes = [
    { categoryId: transfer, addTagIds: [trip] },
    { categoryId: food, notes: 'Theirs', reviewed: false },
    { categoryId: food },
    { categoryId: food, reviewed: true },
    {},
  ];
  const exclusions = [{ excludeFromPlan: false }, {}, { excludeFromReports: true }, {}, {}];
  const [together, single] = [make(), make()];
  const changed = updateEach(
    db,
    together.map((id, index) => ({
      ...{ id, changes: changes[index] ?? {}, exclusions: exclusions[index] },
    })),
    'rule',
  );
  single.forEach((id, index) => {
    updateTransactions(db, [id], changes[index] ?? {}, 'rule');
    updateTransactions(db, [id], exclusions[index] ?? {}, 'rule');
  });
  const plain = (id: string) => {
    const { id: _, createdAt: __, updatedAt: ___, ...row } = read(id);
    return { ...row, tags: tagsOf(id) };
  };
  expect(together.map(plain)).toEqual(single.map(plain));
  expect(plain(together[0] as string)).toMatchObject({
    ...{ excludeFromPlan: false, excludeFromReports: true, tags: [trip] },
    derivedExclusions: ['excludeFromReports'],
  });
  expect(changed.toSorted()).toEqual(together.slice(0, 4).toSorted());
});

describe('linking to recurring occurrences', () => {
  it('gives each transaction its own, takes links away, and leaves everything else alone', () => {
    const seriesId = db
      .insert(recurringSeries)
      .values({
        ...{ name: 'Rent', kind: 'bill', amount: -1000, accountId, startDate: '2026-03-01' },
        schedule: { every: 'month', interval: 1, days: [1] },
      })
      .returning()
      .get().id;
    const [march, april] = ['2026-03-01', '2026-04-01'].map(
      (date) =>
        db
          .insert(recurringOccurrences)
          .values({ seriesId, scheduledDate: date, dueDate: date })
          .returning()
          .get().id,
    ) as [string, string];
    const parts = [{ amount: -400 }, { amount: -600 }];
    const split = createTransaction(db, { ...base(), parts }, 'import').id;
    const whole = createTransaction(db, base(), 'import').id;
    const part = partsOf(split)[0]?.id ?? '';
    const before = read(whole);

    linkOccurrences(db, [
      { transactionId: split, occurrenceId: march },
      { transactionId: whole, occurrenceId: april },
      { transactionId: part, occurrenceId: april },
    ]);
    expect(read(split).recurringOccurrenceId).toBe(march);
    const { updatedAt } = read(whole);
    expect(read(whole)).toEqual({ ...before, recurringOccurrenceId: april, updatedAt });
    expect(read(part).recurringOccurrenceId).toBeNull();

    linkOccurrences(db, [{ transactionId: whole, occurrenceId: null }]);
    expect(read(whole)).toEqual({ ...before, updatedAt: read(whole).updatedAt });
    expect(read(split).recurringOccurrenceId).toBe(march);
  });
});
