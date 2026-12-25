import { describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { nameKey } from '../../../shared/names.ts';
import { conditionsLike, planOffer } from '../../../shared/rule-offer.ts';
import { ruleCreate } from '../../../shared/rules.ts';
import type { Transaction } from '../../../shared/transactions.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import { addAccount, addCategory, createTestDb } from '../../lib/testing.ts';
import { createRule, listRules, moveRule, readKnown, updateRule } from './service.ts';

const payee = (field: 'original' | 'payee', match: 'contains' | 'exact', ...words: string[]) => ({
  payee: { field, match, groups: [words] },
});

function open() {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [coffee, dining] = ['Coffee', 'Dining'].map((name) => addCategory(db, name).id) as [
    string,
    string,
  ];
  const add = (values: object) => createRule(db, ruleCreate.parse(values));
  /** Says yes to the offer for a transaction that was just filed under this category. */
  const accept = (
    originalDescription: string | null,
    categoryId: string,
    payeeName = 'Maple Bean',
  ) => {
    const saved = { accountId, amount: -450, originalDescription, payeeName, categoryId };
    const plan = planOffer(saved as Transaction, listRules(db), readKnown(db), [payeeName]);
    if (!plan) return null;
    if (plan.rule) {
      updateRule(db, plan.rule.id, plan.update);
      if (plan.goesFirst) moveRule(db, plan.rule.id, null);
    } else createRule(db, ruleCreate.parse(plan.create));
    return plan;
  };
  return { db, accountId, coffee, dining, add, accept };
}

/** What an import makes of a row with this text, whatever it takes for the payee. */
async function bring(db: Database, accountId: string, text: string, names: (string | null)[]) {
  const drafts = names.map(
    (payeeName): DraftTransaction => ({
      ...{ accountId, date: '2026-03-10', amount: -700, status: 'cleared', tagIds: [] },
      ...{ originalDescription: text, payeeName },
    }),
  );
  await emit('import.normalise', { db, drafts });
  return drafts.map(({ categoryId, payeeName }) => ({ categoryId, payeeName }));
}

describe('after “Always”, the next import', () => {
  const text = 'MAPLE BEAN 0231 QUAY';
  const names = [text, null, 'Maple Bean'];

  it('has the category, when a rule gives the payee its name', async () => {
    const { db, accountId, coffee, dining, add, accept } = open();
    const rule = add({
      conditions: payee('original', 'contains', 'maple', 'bean'),
      actions: { payeeName: 'Maple Bean', categoryId: coffee, addNote: 'Beans' },
    });
    expect(accept(text, dining)).toMatchObject({ kind: 'payee', rule: { id: rule.id } });
    const row = { categoryId: dining, payeeName: 'Maple Bean' };
    expect(await bring(db, accountId, 'MAPLE BEAN 0417', names)).toEqual([row, row, row]);
    expect(listRules(db)).toMatchObject([
      { id: rule.id, actions: { payeeName: 'Maple Bean', categoryId: dining, addNote: 'Beans' } },
    ]);
    expect(accept(text, dining), 'nothing more to offer').toBeNull();
  });

  it('has it also when a rule above that one decides on the category', async () => {
    const { db, accountId, coffee, dining, add, accept } = open();
    add({ conditions: payee('original', 'contains', 'bean'), actions: { categoryId: coffee } });
    add({
      conditions: payee('original', 'contains', 'maple'),
      actions: { payeeName: 'Maple Bean', categoryId: coffee },
    });
    expect(accept(text, dining)).toMatchObject({ kind: 'like', goesFirst: true });
    const row = { categoryId: dining, payeeName: 'Maple Bean' };
    expect(await bring(db, accountId, text, names)).toEqual([row, row, row]);
    expect(listRules(db)).toHaveLength(3);
  });

  it('has it when no rule knows the text, and once more when that changes', async () => {
    const { db, accountId, coffee, dining, add, accept } = open();
    add({ conditions: { amount: { direction: 'out' } }, actions: { categoryId: coffee } });
    for (const categoryId of [dining, coffee, dining]) {
      expect(accept(text, categoryId)?.kind).toBe('like');
      const found = await bring(db, accountId, 'MAPLE BEAN 0417 QUAY', names);
      expect(found.map((row) => row.categoryId)).toEqual(Array(3).fill(categoryId));
    }
    expect(listRules(db), 'one rule for each text').toHaveLength(2);
  });

  it('has it when the bank’s text is the payee', async () => {
    const { db, accountId, dining, accept } = open();
    expect(accept('MAPLE BEAN', dining)?.conditions).toEqual(payee('payee', 'exact', 'Maple Bean'));
    const [row] = await bring(db, accountId, 'MAPLE BEAN', ['MAPLE BEAN']);
    expect(row?.categoryId).toBe(dining);
  });

  it('is not promised by a rule that is off', () => {
    const { coffee, dining, add, accept } = open();
    const conditions = payee('original', 'contains', 'maple');
    add({ conditions, actions: { payeeName: 'Maple Bean', categoryId: coffee }, enabled: false });
    expect(accept(text, dining)?.kind).toBe('like');
  });

  it('has it after an entry by hand, and the next entry after another yes', async () => {
    const { db, accountId, coffee, dining, add, accept } = open();
    const conditions = payee('original', 'contains', 'maple');
    add({ conditions, actions: { payeeName: 'Maple Bean', categoryId: coffee } });
    expect(accept(null, dining)?.kind).toBe('payee');
    expect((await bring(db, accountId, text, [text]))[0]?.categoryId).toBe(dining);
    expect(accept(null, dining)).toMatchObject({ kind: 'like', create: { applyToManual: true } });
    expect(accept(null, dining)).toBeNull();
  });
});

describe('what finds others like a transaction', () => {
  it.each([
    ['HARBOUR BAKERY #204 "QUAY" 8871', 'contains', ['HARBOUR', 'BAKERY', 'QUAY']],
    // The first word is the name, also with a number in it.
    ['9-NORTH 34567 TORONTO ON', 'contains', ['9-NORTH', 'TORONTO', 'ON']],
    ['34567 NORTH SHORE', 'contains', ['NORTH', 'SHORE']],
    ['4411 88-2', 'exact', ['4411 88-2']],
    // Too short to be looked for inside other texts.
    ['88123 ON', 'exact', ['88123 ON']],
  ])('%s', (originalDescription, match, words) => {
    expect(conditionsLike({ originalDescription, payeeName: null })).toEqual({
      payee: { field: 'original', match, groups: [words] },
    });
  });

  it('is the payee without a bank text', () => {
    const { payee } = conditionsLike({ originalDescription: null, payeeName: 'Maple Bean' });
    expect(payee?.groups.map(([name = '']) => nameKey(name))).toEqual([nameKey('Maple Bean')]);
  });
});
