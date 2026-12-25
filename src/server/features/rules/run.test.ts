import { isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { rules, transactions, transactionTags } from '../../../db/schema/index.ts';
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

  it.each(Array.from({ length: 40 }, (_, round) => round))('do what was shown (%i)', () => {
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
    const preview = previewRules(db, run);
    expect(readAll(db), 'a preview changes nothing').toEqual(before);
    // With no more rows than samples each time, all of them can be compared.
    const shown = new Map(preview.samples.map((sample) => [sample.transactionId, sample]));
    const { counts, changedIds } = applyRules(db, { ...run, token: preview.token });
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
    const { token } = previewRules(db, { overwriteManual: false });
    applyRules(db, { overwriteManual: false, token });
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

it('changes more rows at once than SQLite takes parameters', { timeout: 30_000 }, () => {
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
  const { token } = previewRules(db, { overwriteManual: false });
  expect(applyRules(db, { overwriteManual: false, token }).counts.changed).toBe(35_000);
  const left = isNull(transactions.categoryId);
  expect(db.select().from(transactions).where(left).all()).toEqual([]);
  expect(db.select().from(rules).get()?.matchCount).toBe(35_000);
});
