import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Database } from '../../db/client.ts';
import { rules, transactions, transactionTags, transfers } from '../../db/schema/index.ts';
import { randomFor } from '../../db/seed/index.ts';
import {
  type ExclusionField,
  exclusionFields,
  type ManualField,
  manualFields,
} from '../../shared/lists.ts';
import type { RuleActions } from '../../shared/rules.ts';
import { applyRules, previewRules, runOnDrafts } from '../features/rules/run.ts';
import { createRule } from '../features/rules/service.ts';
import { fillFromDraft, fillFromDrafts } from './drafts.ts';
import type { DraftTransaction } from './hooks.ts';
import { payeeIdFor } from './payees.ts';
import { addAccount, addCategory, addTag, addTransaction, createTestDb } from './testing.ts';
import { createTransaction, updateEach, updateTransactions } from './transactions.ts';

let db: Database;
let [accountId, food, fun, moves, trip] = ['', '', '', '', ''];
beforeEach(() => {
  db = createTestDb();
  accountId = addAccount(db).id;
  food = addCategory(db, 'Food').id;
  fun = addCategory(db, 'Fun').id;
  moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  trip = addTag(db, 'Trip').id;
});

const draft = (values: Partial<DraftTransaction> = {}): DraftTransaction => ({
  ...{ accountId, date: '2026-03-10', amount: -450, status: 'cleared', tagIds: [trip] },
  ...{ originalDescription: 'BAKERY 12', payeeName: 'Bakery', ruleIds: ['a', 'b'] },
  ...{ categoryId: food, categorySource: 'rule', reviewed: true, ...values },
});
const pending = (values: object = {}) =>
  addTransaction(db, { accountId, amount: -450, status: 'pending', ...values }).id;
const read = (id: string) => ({
  ...db.select().from(transactions).where(eq(transactions.id, id)).get(),
  tagIds: db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map(({ tagId }) => tagId),
});

it('gives a transaction that is there what the rules decided, as a rule', () => {
  const id = pending();
  expect(fillFromDraft(db, id, draft())).toEqual(['a', 'b']);
  expect(read(id)).toMatchObject({
    ...{ categoryId: food, categorySource: 'rule', reviewed: true, tagIds: [trip] },
    ...{ manualFields: [], status: 'pending' },
  });
  expect(fillFromDraft(db, id, draft()), 'nothing is left to count').toEqual([]);
});

it('fills in a category but never replaces one, and leaves the owner’s work alone', () => {
  const [filed, byHand] = [pending({ categoryId: fun }), pending()];
  updateTransactions(db, [byHand], { tagIds: [trip], reviewed: true }, 'manual');
  updateTransactions(db, [byHand], { tagIds: [], reviewed: false }, 'manual');
  fillFromDraft(db, filed, draft());
  expect(read(filed)).toMatchObject({ categoryId: fun, tagIds: [trip] });
  fillFromDraft(db, byHand, draft());
  expect(read(byHand)).toMatchObject({ categoryId: food, tagIds: [], reviewed: false });
});

it('fills in what the file said as the file’s, and lets an exclusion that a rule names win', () => {
  const [fromFile, moved] = [pending(), pending()];
  fillFromDraft(db, fromFile, draft({ categorySource: 'import', ruleIds: [] }));
  expect(read(fromFile)).toMatchObject({ categoryId: food, categorySource: 'import' });
  expect(fillFromDraft(db, pending(), draft({ ruleIds: [] }))).toEqual([]);
  fillFromDraft(db, moved, draft({ categoryId: moves, excludeFromPlan: false }));
  expect(read(moved)).toMatchObject({
    ...{ categoryId: moves, excludeFromPlan: false, excludeFromReports: true },
    derivedExclusions: ['excludeFromReports'],
  });
});

it('gives an exclusion that a rule names to one that has a category already', () => {
  const [spent, moved] = [pending({ categoryId: fun }), pending({ categoryId: moves })];
  fillFromDraft(db, spent, draft({ ruleExclusions: { excludeFromReports: true } }));
  expect(read(spent)).toMatchObject({
    ...{ categoryId: fun, excludeFromPlan: false, excludeFromReports: true, derivedExclusions: [] },
  });
  fillFromDraft(db, moved, draft({ ruleExclusions: { excludeFromPlan: false } }));
  expect(read(moved)).toMatchObject({
    ...{ categoryId: moves, excludeFromPlan: false, excludeFromReports: true },
  });
});

it('gives a side of a transfer no category, as a run of the rules does not', () => {
  const other = addAccount(db).id;
  // A link does not count while its other side is deleted.
  const [linked = '', alone = ''] = [null, '2026-03-11T10:00:00.000Z'].map((deletedAt) => {
    const outTransactionId = pending();
    const inTransactionId = addTransaction(db, { accountId: other, amount: 450 }).id;
    db.insert(transfers).values({ outTransactionId, inTransactionId }).run();
    db.update(transactions).set({ deletedAt }).where(eq(transactions.id, inTransactionId)).run();
    return outTransactionId;
  });

  const own = draft({ excludeFromPlan: true, ruleExclusions: { excludeFromReports: true } });
  expect(fillFromDraft(db, linked, own)).toEqual(['a', 'b']);
  expect(read(linked)).toMatchObject({
    ...{ categoryId: null, categorySource: null, tagIds: [trip], reviewed: true, amount: -450 },
    // The first belongs to the category that it does not get. The second a rule names itself.
    ...{ excludeFromPlan: false, excludeFromReports: true },
  });
  const onlyFiled = { tagIds: [], reviewed: undefined };
  expect(fillFromDraft(db, linked, draft(onlyFiled)), 'nothing to count').toEqual([]);
  fillFromDraft(db, linked, draft({ ...onlyFiled, categorySource: 'import' }));
  expect(read(linked), 'nor the file’s').toMatchObject({ categoryId: null });
  fillFromDraft(db, alone, draft());
  expect(read(alone)).toMatchObject({ categoryId: food, categorySource: 'rule' });
});

it('leaves a split and its parts alone', () => {
  const parts = [{ amount: -300, categoryId: food }, { amount: -150 }];
  const { id } = createTransaction(
    db,
    { accountId, date: '2026-03-10', amount: -450, parts },
    'manual',
  );
  const all = () => [db.select().from(transactions).all(), db.select().from(transactionTags).all()];
  const before = all();
  const named = draft({ excludeFromReports: true, ruleExclusions: { excludeFromReports: true } });
  for (const row of before[0] as { id: string }[]) {
    expect(fillFromDraft(db, row.id, named)).toEqual([]);
  }
  expect(all()).toEqual(before);
  expect(id).toBeTruthy();
});

/** The three steps of ARCHITECTURE, "A draft that matches a transaction". */
function match(id: string, draft: DraftTransaction) {
  const { categoryId, tagIds, notes, reviewed, payeeName, manualFields = [] } = draft;
  const { excludeFromPlan, excludeFromReports } = draft;
  const payeeId = payeeName ? payeeIdFor(db, payeeName) : null;
  const has = (field: ManualField) => manualFields.includes(field);
  updateEach(
    db,
    [
      {
        id,
        changes: {
          ...(has('payee') && { payeeId }),
          ...(has('category') && { categoryId }),
          ...(has('tags') && { tagIds }),
          ...(has('notes') && { notes }),
          ...(has('reviewed') && { reviewed }),
        },
        exclusions: {
          ...(has('excludeFromPlan') && { excludeFromPlan }),
          ...(has('excludeFromReports') && { excludeFromReports }),
        },
        manualFields,
      },
    ],
    'manual',
  );
  const ruleIds = fillFromDraft(db, id, draft);
  const row = read(id);
  const facts = { originalDescription: draft.originalDescription, status: draft.status };
  const empty = { ...(!row.payeeId && { payeeId }), ...(!row.notes && notes && { notes }) };
  updateTransactions(db, [id], { ...facts, ...empty }, 'import');
  return ruleIds;
}
/** Adds the draft as a new row. */
const add = ({
  payeeName,
  ruleIds: _,
  ruleExclusions: __,
  externalId: ___,
  ...values
}: DraftTransaction) =>
  createTransaction(
    db,
    { ...values, payeeId: payeeName ? payeeIdFor(db, payeeName) : null },
    'import',
  ).id;
const rule = (actions: RuleActions) =>
  createRule(db, {
    ...{ name: '', enabled: true, stopProcessing: false, applyToManual: false, place: 'last' },
    conditions: { payee: { field: 'original', match: 'contains', groups: [['bakery']] } },
    actions,
  }).id;
const plain = (values: Partial<DraftTransaction> = {}): DraftTransaction => ({
  ...{ accountId, date: '2026-03-10', amount: -450, status: 'cleared', tagIds: [] },
  ...{ originalDescription: 'BAKERY 12', payeeName: 'Bakery', ...values },
});
async function runAll() {
  const run = { overwriteManual: false };
  const { token } = await previewRules(db, run);
  await applyRules(db, { ...run, token });
}

it.each<[string, () => Partial<DraftTransaction>, () => object]>([
  [
    'a category, the same as the row has by now',
    () => ({ categoryId: food, manualFields: ['category'] }),
    () => ({ categoryId: food, categorySource: 'manual', manualFields: ['category'] }),
  ],
  [
    'no category',
    () => ({ categoryId: null, manualFields: ['category'] }),
    () => ({ categoryId: null, manualFields: ['category'] }),
  ],
  [
    'that it is not reviewed',
    () => ({ reviewed: false, manualFields: ['reviewed'] }),
    () => ({ reviewed: false, manualFields: ['reviewed'] }),
  ],
  ['no tags', () => ({ manualFields: ['tags'] }), () => ({ tagIds: [], manualFields: ['tags'] })],
])('keeps what the owner chose in the preview from the rules: %s', async (_, chosen, expected) => {
  rule({ categoryId: fun, reviewed: true, ...('tagIds' in expected() && { addTagIds: [trip] }) });
  const incoming = plain(chosen());
  await runOnDrafts(db, [incoming]);
  await runOnDrafts(db, [incoming]);
  const [blank, filed] = [pending(), pending()];
  updateTransactions(db, [filed], { categoryId: food, reviewed: true }, 'rule');
  const ids = [blank, filed, add(incoming)];
  match(blank, incoming);
  match(filed, incoming);
  for (const id of ids) expect(read(id)).toMatchObject(expected());
  if (incoming.manualFields?.includes('tags')) return;
  await runAll();
  for (const id of ids) expect(read(id), 'after a run').toMatchObject(expected());
});

it('takes the exclusions of a category only together with the category', async () => {
  rule({ categoryId: moves });
  const incoming = plain({ excludeFromPlan: false, excludeFromReports: false });
  await runOnDrafts(db, [incoming]);
  const filed = pending({ categoryId: food });
  match(filed, incoming);
  expect(read(filed)).toMatchObject({
    ...{ categoryId: food, excludeFromPlan: false, excludeFromReports: false },
  });
});

it('ends the same for a new row as for an empty one that it matches', async () => {
  const random = randomFor('drafts');
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
  const maybe = <T extends object>(values: () => T) => (random() < 0.4 ? values() : {});
  const flag = () => random() < 0.5;
  const other = addTag(db, 'Other').id;
  const rent = addCategory(db, 'Rent', { kind: 'transfer' }).id;
  const category = () => pick([food, fun, moves, rent]);
  const excluded = (field: ExclusionField) => maybe(() => ({ [field]: flag() }));
  for (let round = 0; round < 300; round++) {
    db.delete(rules).run();
    for (let count = Math.floor(random() * 4); count > 0; count--) {
      rule({
        reviewed: flag(),
        ...maybe(() => ({ categoryId: category() })),
        ...maybe(() => ({ addTagIds: [pick([trip, other])] })),
        ...maybe(() => ({ payeeName: 'Corner Bakery' })),
        ...maybe(() => ({ addNote: 'From a rule' })),
        ...excluded('excludeFromPlan'),
        ...excluded('excludeFromReports'),
      });
    }
    const values: Partial<DraftTransaction> = {
      ...maybe(() => ({ categoryId: category(), categorySource: 'import' as const })),
      ...maybe(() => ({ tagIds: [trip] })),
      ...maybe(() => ({ notes: 'From the file' })),
      ...maybe(() => ({ reviewed: flag() })),
      ...excluded('excludeFromPlan'),
      ...excluded('excludeFromReports'),
    };
    // The owner chooses about one row in two, and never leaves an exclusion open.
    const chosen: ManualField[] = flag() ? [] : manualFields.filter(() => random() < 0.3);
    if (chosen.includes('category')) values.categoryId = pick([null, category()]);
    if (chosen.includes('reviewed')) values.reviewed = flag();
    if (chosen.includes('notes')) values.notes = pick([null, 'Mine']);
    for (const field of exclusionFields) if (chosen.includes(field)) values[field] = flag();
    const incoming = plain({ ...values, manualFields: chosen });
    await runOnDrafts(db, [incoming]);
    const [added, matched] = [add(incoming), pending()];
    match(matched, incoming);
    const shown = (id: string) => {
      const row = read(id);
      const { payeeId, categoryId, categorySource, notes, reviewed, tagIds } = row;
      const { excludeFromPlan, excludeFromReports, derivedExclusions, manualFields } = row;
      return {
        ...{ payeeId, categoryId, categorySource, notes, reviewed, tagIds: tagIds.sort() },
        ...{ excludeFromPlan, excludeFromReports, derivedExclusions, manualFields },
      };
    };
    expect(shown(matched), JSON.stringify({ round, incoming })).toEqual(shown(added));
  }
});

it('fills in many at once as one after another would', () => {
  const other = addAccount(db).id;
  const make = () => {
    const linked = pending();
    const side = addTransaction(db, { accountId: other, amount: 450 }).id;
    db.insert(transfers).values({ outTransactionId: linked, inTransactionId: side }).run();
    const byHand = pending();
    updateTransactions(db, [byHand], { tagIds: [trip], reviewed: true }, 'manual');
    updateTransactions(db, [byHand], { tagIds: [], reviewed: false }, 'manual');
    const parts = [{ amount: -300, categoryId: food }, { amount: -150 }];
    const base = { accountId, date: '2026-03-10', amount: -450 };
    const split = createTransaction(db, { ...base, parts }, 'manual').id;
    return [pending(), pending({ categoryId: fun }), linked, byHand, split, pending()];
  };
  const drafts = [
    draft({ ruleIds: ['a'] }),
    draft({ categoryId: moves, ruleIds: ['b', 'b'] }),
    draft({ ruleIds: ['c'], ruleExclusions: { excludeFromPlan: true } }),
    draft({ ruleIds: ['d'], categorySource: 'import' }),
    draft({ ruleIds: ['e'] }),
    draft({ ruleIds: ['f'], categoryId: null, tagIds: [], reviewed: undefined }),
  ];
  const [together, single] = [make(), make()];
  const of = (id: string, index: number) => ({ id, draft: drafts[index] as DraftTransaction });
  const counted = fillFromDrafts(db, [...together.map(of), { id: 'gone', draft: draft() }]);
  expect(counted).toEqual(single.flatMap((id, i) => fillFromDraft(db, id, of(id, i).draft)));
  expect(counted, 'the fourth only got what the file said').toEqual(['a', 'b', 'b', 'c']);
  const plain = (id: string) => {
    const { id: _, createdAt: __, updatedAt: ___, ...row } = read(id);
    return row;
  };
  expect(together.map(plain)).toEqual(single.map(plain));
});
