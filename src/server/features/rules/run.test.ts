import { isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { rules, transactions, transactionTags, transfers } from '../../../db/schema/index.ts';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { exclusionFields } from '../../../shared/lists.ts';
import { nameKey } from '../../../shared/names.ts';
import {
  type RuleActions,
  type RuleConditions,
  type RulePreview,
  type RuleSample,
  ruleCreate,
} from '../../../shared/rules.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { createTransaction, updateTransactions } from '../../lib/transactions.ts';
import { applyRules, previewRules } from './run.ts';
import { createRule, deleteRule, listRules } from './service.ts';

const addRule = (db: Database, values: object) => createRule(db, ruleCreate.parse(values));

/** Every transaction and part as it is stored, with its tags and the name of its payee. */
function readAll(db: Database) {
  const names = new Map(
    db.query.payees
      .findMany()
      .sync()
      .map(({ id, name }) => [id, name]),
  );
  const tags = Map.groupBy(
    db.select().from(transactionTags).all(),
    ({ transactionId }) => transactionId,
  );
  return new Map(
    db
      .select()
      .from(transactions)
      .all()
      .map(({ updatedAt: _, payeeId, ...row }) => [
        row.id,
        {
          ...row,
          payeeName: payeeId && names.get(payeeId),
          tagIds: (tags.get(row.id) ?? []).map(({ tagId }) => tagId).sort(),
        },
      ]),
  );
}

describe('random rules over random transactions', () => {
  const random = randomFor('rules');
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
  const some = <T>(items: readonly T[], chance = 0.4) => items.filter(() => random() < chance);
  const maybe = <T extends object>(values: T, chance = 0.4) => (random() < chance ? values : {});

  it.each(Array.from({ length: 40 }, (_, round) => round))('do what was shown (%i)', async () => {
    const db = createTestDb();
    const accountIds = ['A', 'B'].map((name) => addAccount(db, { name }).id);
    const kinds = ['expense', 'income', 'transfer', 'transfer'] as const;
    const categoryIds = kinds.map((kind, index) => addCategory(db, `C${index}`, { kind }).id);
    const tagIds = ['x', 'y', 'z'].map((name) => addTag(db, name).id);
    const payeeNames = ['Moon', 'Sun', 'Été'];
    const payeeIds = payeeNames.map((name) => addPayee(db, name).id);
    const words = ['moon', 'sun', 'été', '12', 'co'];
    const text = () => some(words, 0.5).join(' ').toUpperCase() || null;

    const values = () => ({
      ...maybe({ categoryId: pick(categoryIds) }, 0.6),
      ...maybe({ payeeId: pick(payeeIds) }, 0.7),
      ...maybe({ notes: 'Old' }),
      ...maybe({ reviewed: random() < 0.5 }),
      ...maybe({ excludeFromPlan: random() < 0.5 }, 0.3),
      ...maybe({ excludeFromReports: random() < 0.5 }, 0.3),
      tagIds: some(tagIds, 0.3),
    });
    for (let index = 0; index < 60; index++) {
      const amount = Math.round((random() - 0.5) * 20) * 100;
      const parts = random() < 0.1 ? [{ amount: 300 }, { amount: amount - 300 }] : [];
      const { id } = createTransaction(
        db,
        {
          ...{ accountId: pick(accountIds), date: `2026-03-${10 + (index % 20)}`, amount, parts },
          ...{ originalDescription: random() < 0.8 ? text() : null, ...values() },
        },
        pick(['import', 'manual', 'rule']),
      );
      const { tagIds: _, ...changes } = values();
      if (parts.length === 0) updateTransactions(db, [id], changes, pick(['manual', 'rule']));
      if (random() < 0.1) updateTransactions(db, [id], { deletedAt: '2026-04-01' }, 'manual');
    }

    const conditions = (): RuleConditions => {
      const match = pick(['contains', 'exact', 'starts_with', 'regex'] as const);
      const group = match === 'contains' ? [pick(words), pick(words)] : [pick(words)];
      const field = pick(['original', 'payee'] as const);
      const [low, high] = [Math.floor(random() * 5) * 100 + 100, 700];
      return {
        accountIds: random() < 0.3 ? [pick(accountIds)] : accountIds,
        ...maybe({ payee: { field, match, groups: [group, group.toReversed()] } }, 0.6),
        ...maybe({
          amount: {
            direction: pick(['in', 'out'] as const),
            ...maybe({
              compare: pick([
                { is: 'between' as const, value: low, max: high },
                { is: 'greater' as const, value: low },
              ]),
            }),
          },
        }),
      };
    };
    const actions = (): RuleActions => ({
      ...maybe({ categoryId: pick(categoryIds) }, 0.6),
      ...maybe({ payeeName: pick([...payeeNames, 'New']) }),
      ...maybe({ addTagIds: some(tagIds) }),
      ...maybe({ addNote: pick(['One', 'Two']) }),
      ...maybe({ reviewed: random() < 0.5 }),
      ...maybe({ excludeFromPlan: random() < 0.5 }),
      ...maybe({ excludeFromReports: random() < 0.5 }),
    });
    const ids = Array.from({ length: 5 }, () => {
      const flags = { stopProcessing: random() < 0.2, applyToManual: random() < 0.6 };
      const wanted = { ...actions(), ...maybe({ reviewed: true }, 0.5) };
      return addRule(db, {
        ...{ conditions: conditions(), ...flags },
        actions: Object.keys(wanted).length > 0 ? wanted : { reviewed: true },
      }).id;
    });

    const run = { overwriteManual: random() < 0.3, ...maybe({ ruleId: pick(ids) }, 0.3) };
    const before = readAll(db);
    const preview = await previewRules(db, run);
    expect(readAll(db), 'a preview changes nothing').toEqual(before);
    // With no more rows than samples each time, all of them can be compared.
    const shown = new Map(preview.samples.map((sample) => [sample.transactionId, sample]));
    const { counts, changedIds } = await applyRules(db, { ...run, token: preview.token });
    expect(preview).toMatchObject(counts);
    expect(counts.matched).toBe(counts.changed + counts.kept + counts.unchanged);
    expect(changedIds).toHaveLength(counts.changed);

    const after = readAll(db);
    const isAllShown = counts.changed <= preview.samples.length;
    const really: string[] = [];
    for (const [id, was] of before) {
      const is = after.get(id);
      if (JSON.stringify(is) === JSON.stringify(was)) continue;
      really.push(id);
      const sample = shown.get(id);
      if (!sample) {
        expect(isAllShown, 'a change that the preview left out').toBe(false);
        continue;
      }
      expect(visible(is)).toEqual(visible({ ...was, ...expected(was, sample) }));
      if (!run.overwriteManual) expect(is?.manualFields).toEqual(was.manualFields);
    }
    expect(really.toSorted()).toEqual(changedIds.toSorted());
  });

  type Stored = NonNullable<ReturnType<ReturnType<typeof readAll>['get']>>;
  const expected = (was: Stored, { changes }: RuleSample) => {
    const { addTagIds = [], ...others } = changes;
    return { ...others, tagIds: [...was.tagIds, ...addTagIds].sort() };
  };
  /** What the owner sees. A name that is known already keeps the way it is written. */
  const visible = (row: Partial<Stored> = {}) => ({
    ...Object.fromEntries(
      (['amount', 'date', 'categoryId', 'notes', 'reviewed', ...exclusionFields] as const).map(
        (key) => [key, row[key]],
      ),
    ),
    payee: nameKey(row.payeeName ?? ''),
    tagIds: row.tagIds,
  });
});

describe('the demo household', () => {
  const db = createTestDb();
  const { app } = testApp({ db });
  const call = requester(app, '/api/rules');
  beforeAll(() => seedBase({ db, today: '2026-06-20', random: randomFor('base') }));

  it('changes what a query written for it finds, and nothing else', async () => {
    const all = <T>(query: string, ...values: unknown[]) =>
      db.$client.prepare(query).all(...values) as T[];
    const [coffee] = all<{ id: string }>(
      `select id from categories where name = 'Coffee and treats'`,
    );
    const matching = `from transactions t where t.parent_id is null and t.deleted_at is null
      and lower(t.original_description) like '%flannel%loaf%' and t.amount <= -2000 and t.amount >= -9000
      and not exists (select 1 from transactions p where p.parent_id = t.id and p.deleted_at is null)`;
    const isByHand = `exists (select 1 from json_each(t.manual_fields) where value = 'category')`;
    const isOther = `t.category_id is not '${coffee?.id}'`;
    const ids = (where: string) =>
      all<{ id: string }>(`select t.id ${matching} and ${where} order by t.id`).map(({ id }) => id);
    const free = ids(`${isOther} and not ${isByHand}`);
    const kept = ids(`${isOther} and ${isByHand}`);
    expect(free.length).toBeGreaterThan(5);
    expect(kept.length).toBeGreaterThan(2);
    const others = all(
      `select * from transactions where id not in (${free.map(() => '?')})`,
      ...free,
    );

    const { body: rule } = await call('POST', '', {
      conditions: {
        payee: { field: 'original', match: 'contains', groups: [['Flannel', 'loaf']] },
        amount: { direction: 'out', compare: { is: 'between', value: 2000, max: 9000 } },
      },
      actions: { categoryId: coffee?.id },
    });
    const preview: RulePreview = (await call('POST', '/preview', { ruleId: rule.id })).body;
    expect(preview).toMatchObject({
      ...{ matched: ids('true').length, changed: free.length, partly: 0, kept: kept.length },
    });
    const { token } = preview;
    const { body } = await call('POST', '/apply', { ruleId: rule.id, token });
    expect(body.changed).toBe(free.length);
    expect(ids(`t.category_id = '${coffee?.id}' and t.category_source = 'rule'`)).toEqual(free);
    expect(
      all(`select * from transactions where id not in (${free.map(() => '?')})`, ...free),
    ).toEqual(others);
  });
});

describe('rows on their way in', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const food = addCategory(db, 'Food').id;
  const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const tagId = addTag(db, 'Trip').id;
  const draft = (values: Partial<DraftTransaction> = {}): DraftTransaction => ({
    ...{ accountId, date: '2026-03-10', amount: -450, status: 'cleared', tagIds: [] },
    ...{ originalDescription: 'BAKERY LUNE 12', payeeName: 'Bakery Lune', ...values },
  });
  const bring = async (...drafts: DraftTransaction[]) => {
    await emit('import.normalise', { db, drafts });
    return drafts;
  };
  const conditions = {
    payee: { field: 'original', match: 'starts_with', groups: [['bakery']] },
  };

  beforeAll(() => {
    addRule(db, {
      conditions,
      actions: { categoryId: food, payeeName: 'Lune', addTagIds: [tagId], addNote: 'Bread' },
    });
    addRule(db, {
      conditions: { amount: { direction: 'in' } },
      actions: { categoryId: moves, excludeFromPlan: false, reviewed: true },
    });
  });

  it('get what the rules say, and keep the bank’s text', async () => {
    const other = draft({ originalDescription: 'HARDWARE', payeeName: 'Hardware' });
    const [first, second] = await bring(draft(), { ...other });
    const [bread] = listRules(db);
    expect(first).toEqual({
      ...draft({ payeeName: 'Lune', tagIds: [tagId], notes: 'Bread' }),
      ...{ categoryId: food, categorySource: 'rule', ruleIds: [bread?.id] },
    });
    expect(second).toEqual({ ...other, ruleIds: [] });
  });

  it('can be sent through again, and keep a note from the file', async () => {
    const once = await bring(draft({ categoryId: moves, categorySource: 'import', notes: 'File' }));
    expect(once[0]).toMatchObject({ categoryId: food, categorySource: 'rule', notes: 'File' });
    const [twice] = await bring({ ...(once[0] as DraftTransaction) });
    expect(twice).toMatchObject({ ...once[0], ruleIds: [] });
  });

  it('take a transfer category’s exclusions when they are saved, less what a rule names', async () => {
    const [into] = await bring(draft({ amount: 900, originalDescription: 'FROM SAVINGS' }));
    if (!into) throw new Error('No draft');
    expect(into).toMatchObject({ categoryId: moves, excludeFromPlan: false, reviewed: true });
    expect(into).not.toHaveProperty('excludeFromReports');
    const { payeeName: _, externalId: __, ruleIds: ___, ...values } = into;
    expect(createTransaction(db, values, 'import')).toMatchObject({
      ...{ categorySource: 'rule', manualFields: [], excludeFromPlan: false },
      ...{ excludeFromReports: true, derivedExclusions: ['excludeFromReports'] },
    });
    // The same rule over the same row, once it is there.
    const { id } = addTransaction(db, {
      ...{ accountId, amount: 900, originalDescription: 'FROM SAVINGS' },
    });
    const { token } = await previewRules(db, { overwriteManual: false });
    await applyRules(db, { overwriteManual: false, token });
    const row = db.query.transactions.findFirst({ where: (t, { eq }) => eq(t.id, id) }).sync();
    expect(row).toMatchObject({
      ...{ categoryId: moves, excludeFromPlan: false, excludeFromReports: true },
      derivedExclusions: ['excludeFromReports'],
    });
  });

  it('keep the exclusion a rule names when it takes a transfer category away', async () => {
    const named = { categoryId: food, excludeFromPlan: true };
    const { id } = addRule(db, { conditions, actions: named, place: 'first' });
    const [row] = await bring(draft({ categoryId: moves, categorySource: 'import' }));
    expect(row).toMatchObject(named);
    expect(row).not.toHaveProperty('excludeFromReports');
    deleteRule(db, id);
  });

  it('get an exclusion that a rule names, also where the file said otherwise', async () => {
    const named = { categoryId: moves, excludeFromPlan: true };
    const { id } = addRule(db, { conditions, actions: named, place: 'first' });
    const drafts = await bring(
      draft({ excludeFromPlan: false, excludeFromReports: false }),
      draft({ excludeFromReports: false }),
      draft(),
    );
    deleteRule(db, id);
    for (const { payeeName: _, externalId: __, ruleIds: ___, ...values } of drafts) {
      expect(createTransaction(db, values, 'import')).toMatchObject({
        ...{ ...named, excludeFromReports: true },
        derivedExclusions: [...exclusionFields],
      });
    }
  });

  it('keep what the owner chose in the preview', async () => {
    const chosen = { categoryId: null, payeeName: 'Mine' };
    const [row] = await bring(draft({ ...chosen, manualFields: ['category', 'payee'] }));
    expect(row).toMatchObject({ ...chosen, tagIds: [tagId], notes: 'Bread' });
  });

  it('count for their rules once they are saved', async () => {
    const counts = () => listRules(db).map(({ matchCount }) => matchCount);
    const before = counts();
    const drafts = await bring(draft(), draft(), draft({ amount: 5, originalDescription: 'X' }));
    expect(counts()).toEqual(before);
    const ruleIds = drafts.flatMap((draft) => draft.ruleIds ?? []);
    await emit('transactions.changed', { db, transactionIds: [], source: 'import', ruleIds });
    expect(counts()).toEqual([(before[0] ?? 0) + 2, (before[1] ?? 0) + 1]);
  });
});

it('changes more rows at once than SQLite takes parameters', async () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const categoryId = addCategory(db, 'Food').id;
  db.transaction((tx) => {
    for (let index = 0; index < 35_000; index++) {
      const values = { accountId, date: '2026-03-10', amount: -index };
      tx.insert(transactions)
        .values({ ...values, originalDescription: `SHOP ${index}` })
        .run();
    }
  });
  addRule(db, { conditions: { accountIds: [accountId] }, actions: { categoryId } });
  const { token } = await previewRules(db, { overwriteManual: false });
  const { counts } = await applyRules(db, { overwriteManual: false, token });
  expect(counts.changed).toBe(35_000);
  const left = isNull(transactions.categoryId);
  expect(db.select().from(transactions).where(left).all()).toEqual([]);
  expect(db.select().from(rules).get()?.matchCount).toBe(35_000);
});

describe('rules that take long', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const random = randomFor('long texts');
  const letters = 'ABCDEFGHIJKLM';
  const text = () =>
    Array.from({ length: 200 }, () => letters[Math.floor(random() * letters.length)]).join('');
  const texts = Array.from({ length: 10_000 }, text);
  // As large as a rule may be, on texts that keep every way through it open.
  const slow = {
    conditions: {
      payee: { field: 'original', match: 'regex', groups: Array(20).fill(['[a-m].{25}!']) },
    },
    actions: { reviewed: true },
  };
  const quick = {
    conditions: { payee: { field: 'original', match: 'starts_with', groups: [['a']] } },
    actions: { addNote: 'Quick' },
  };
  let ids: string[] = [];
  beforeAll(() => {
    db.transaction((tx) => {
      for (const originalDescription of texts) {
        const values = { accountId, date: '2026-03-10', amount: -100, originalDescription };
        tx.insert(transactions).values(values).run();
      }
    });
    ids = Array.from({ length: 20 }, () => addRule(db, slow).id);
    addRule(db, quick);
  });

  /** The longest time in which nothing else got its turn. */
  const longestWait = async (work: () => Promise<unknown>) => {
    let [longest, last, isOver] = [0, performance.now(), false];
    const tick = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (!isOver) setImmediate(tick);
    };
    tick();
    await work();
    isOver = true;
    return Math.max(longest, performance.now() - last);
  };

  // The limits are generous, for a busy machine. By itself, it takes about a tenth of them.
  it.each([
    ['/preview', {}],
    ['/apply', { token: 'x' }],
  ])(
    'are refused when one is asked for at %s, and let others through until then',
    async (path, json) => {
      const start = performance.now();
      const waited = await longestWait(async () => {
        const { app } = testApp({ db });
        // The last one, after others have used up the time for them all.
        const ruleId = ids.at(-1);
        const { status, body } = await requester(app, '/api/rules')('POST', path, {
          ruleId,
          ...json,
        });
        expect([status, body.error.code]).toEqual([422, 'rule_too_slow']);
        expect(body.error.details).toEqual({ ruleId });
      });
      expect(waited).toBeLessThan(3000);
      expect(performance.now() - start).toBeLessThan(20_000);
    },
  );

  it('do not stand in the way of a new rule below them', async () => {
    const { app } = testApp({ db });
    const call = requester(app, '/api/rules');
    // A new rule below them all, larger than what they leave of the time for all.
    const wide = {
      conditions: {
        payee: {
          ...{ field: 'original', match: 'contains' },
          groups: Array.from({ length: 50 }, (_, index) => [`z${index}`]).with(-1, ['a']),
        },
      },
      actions: { reviewed: true },
    };
    const { status, body } = await call('POST', '/preview', { draft: wide });
    expect([status, body.changed]).toEqual([200, texts.filter((t) => t.includes('A')).length]);
    expect(body.slowRuleIds).toEqual(ids);
  });

  it('do not stand in the way of others, and are named', async () => {
    const { app } = testApp({ db });
    const call = requester(app, '/api/rules');
    const isQuick = texts.filter((text) => text.startsWith('A')).length;
    const all = await call('POST', '/preview', {});
    expect(all.body).toMatchObject({ changed: isQuick, slowRuleIds: ids });
    const { token } = all.body;
    expect((await call('POST', '/apply', { token })).body).toMatchObject({ changed: isQuick });
    const changed = db.select().from(transactions).all();
    expect(changed.filter(({ notes }) => notes === 'Quick')).toHaveLength(isQuick);
    expect(changed.some(({ reviewed }) => reviewed)).toBe(false);
  });

  it('are left out as a whole when they have matched some rows already', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const slowRuleIds: string[] = [];
    // The first is what the rule looks for, and it takes too long only later on.
    const drafts = [`${'a'.repeat(26)}!`, ...texts.slice(0, 5000)].map(
      (originalDescription): DraftTransaction => ({
        ...{ accountId, date: '2026-03-10', amount: -100, status: 'cleared', tagIds: [] },
        ...{ originalDescription, payeeName: null },
      }),
    );
    const alone = drafts.slice(0, 1).map((draft) => ({ ...draft }));
    await emit('import.normalise', { db, drafts: alone });
    const quickId = listRules(db).at(-1)?.id;
    expect(alone[0]).toMatchObject({
      reviewed: true,
      ruleIds: expect.arrayContaining([ids[0], quickId]),
    });
    await emit('import.normalise', { db, drafts, slowRuleIds });
    expect(slowRuleIds).toEqual(ids);
    expect(drafts[0]).toMatchObject({ ruleIds: [quickId], notes: 'Quick' });
    expect(drafts[0]?.reviewed).toBeUndefined();
    warn.mockRestore();
  });

  it('stop when whoever asked for a preview has left', async () => {
    const { app } = testApp({ db });
    const request = new AbortController();
    const asked = app.request('/api/rules/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: request.signal,
    });
    setImmediate(() => request.abort());
    const answer = await asked;
    expect([answer.status, (await answer.json()).error.code]).toEqual([409, 'stopped']);
  });

  it('are left out of an import, which goes on', { timeout: 60_000 }, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const drafts = texts.slice(0, 5000).map((originalDescription): DraftTransaction => {
      const values = { date: '2026-03-10', amount: -100, status: 'cleared' as const, tagIds: [] };
      return { accountId, ...values, originalDescription, payeeName: null };
    });
    const slowRuleIds: string[] = [];
    const waited = await longestWait(() => emit('import.normalise', { db, drafts, slowRuleIds }));
    expect(waited).toBeLessThan(3000);
    expect(slowRuleIds).toEqual(ids);
    expect(warn).toHaveBeenCalledTimes(ids.length);
    warn.mockRestore();
    const isQuick = (text: string | null) => text?.startsWith('A');
    for (const { originalDescription, notes, reviewed } of drafts) {
      expect([notes, reviewed]).toEqual([
        isQuick(originalDescription) ? 'Quick' : undefined,
        undefined,
      ]);
    }
  });
});

it('refuses what replaces other values than the preview showed', async () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [food, fun, home] = ['Food', 'Fun', 'Home'].map((name) => addCategory(db, name).id);
  const id = addTransaction(db, { accountId, amount: -1, originalDescription: 'X' }).id;
  updateTransactions(db, [id], { categoryId: food }, 'import');
  addRule(db, { conditions: { accountIds: [accountId] }, actions: { categoryId: home } });
  const run = { overwriteManual: false };
  const { token } = await previewRules(db, run);
  // The rule would do just the same, but what it replaces is not what the owner saw.
  updateTransactions(db, [id], { categoryId: fun }, 'import');
  await expect(applyRules(db, { ...run, token })).rejects.toMatchObject({ status: 409 });
  expect(readAll(db).get(id)?.categoryId).toBe(fun);
  const { token: next } = await previewRules(db, run);
  expect((await applyRules(db, { ...run, token: next })).counts.changed).toBe(1);
});

it('leaves both sides of a linked transfer their category', async () => {
  const db = createTestDb();
  const [from, to] = [addAccount(db).id, addAccount(db).id];
  const [moves, food] = [
    addCategory(db, 'Moves', { kind: 'transfer' }).id,
    addCategory(db, 'Food').id,
  ];
  const add = (accountId: string, amount: number) =>
    addTransaction(db, { accountId, amount, originalDescription: 'X', categoryId: moves }).id;
  const [out, into, alone] = [add(from, -500), add(to, 500), add(from, -700)];
  db.insert(transfers).values({ outTransactionId: out, inTransactionId: into }).run();
  addRule(db, { conditions: { accountIds: [from, to] }, actions: { categoryId: food } });
  const run = { overwriteManual: true };
  const { token, changed } = await previewRules(db, run);
  expect(changed).toBe(1);
  await applyRules(db, { ...run, token });
  const categories = [out, into, alone].map((id) => readAll(db).get(id)?.categoryId);
  expect(categories).toEqual([moves, moves, food]);
});

it('gives up when something else is written each time it is ready', async () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const id = addTransaction(db, { accountId, amount: -1, originalDescription: 'X' }).id;
  addRule(db, { conditions: { accountIds: [accountId] }, actions: { reviewed: true } });
  const run = { overwriteManual: false };
  const { token } = await previewRules(db, run);
  let isBusy = true;
  let written = 0;
  // After each step of the work, and before anything that waits for the next turn.
  const write = () => {
    if (!isBusy) return;
    written += 1;
    addPayee(db, `Payee ${written}`);
    queueMicrotask(write);
  };
  queueMicrotask(write);
  await expect(
    applyRules(db, { ...run, token }).finally(() => {
      isBusy = false;
    }),
  ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Something changed') });
  expect(written).toBeGreaterThanOrEqual(5);
  expect(readAll(db).get(id)?.reviewed).toBe(false);
});

it('sees what is written while it works something out', async () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [food, fun] = [addCategory(db, 'Food').id, addCategory(db, 'Fun').id];
  const add = () => addTransaction(db, { accountId, amount: -1, originalDescription: 'X' }).id;
  const list = [add(), add(), add()];
  addRule(db, { conditions: { accountIds: [accountId] }, actions: { categoryId: food } });
  const run = { overwriteManual: false };
  const { token } = await previewRules(db, run);
  const categoryOf = (id: string) => readAll(db).get(id)?.categoryId;

  // It has read everything by the time it first lets others go on.
  const applying = applyRules(db, { ...run, token });
  addPayee(db, 'Somebody else');
  expect((await applying).counts.changed, 'nothing that matters').toBe(3);
  updateTransactions(db, list, { categoryId: null }, 'import');

  const next = await previewRules(db, run);
  const outdated = applyRules(db, { ...run, token: next.token });
  const [first = '', second = ''] = list;
  updateTransactions(db, [first], { categoryId: fun }, 'manual');
  await expect(outdated).rejects.toMatchObject({ status: 409 });
  expect([categoryOf(first), categoryOf(second)]).toEqual([fun, null]);
});
