import { describe, expect, it } from 'vitest';
import { importBatches, payeeAliases, rules } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { nameKey } from '../../../shared/names.ts';
import { conditionsLike, type RuleOffer } from '../../../shared/rule-offer.ts';
import { type RuleItem, runRules } from '../../../shared/rules.ts';
import type { Transaction } from '../../../shared/transactions.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { readBook } from './run.ts';

const looksFor = (field: 'original' | 'payee', match: string, ...words: string[]) => ({
  payee: { field, match, groups: [words] },
});

const offerOf = (transactionId: string, categoryId: string) =>
  `/rules/offer?${new URLSearchParams({ transactionId, categoryId })}`;

function open() {
  const db = createTestDb();
  const call = requester(testApp({ db }).app, '/api');
  const [accountId, other] = [addAccount(db).id, addAccount(db).id];
  const [coffee = '', dining = '', transit = ''] = ['Coffee', 'Dining', 'Transit'].map(
    (name) => addCategory(db, name).id,
  );
  const add = async (values: object): Promise<RuleItem> => {
    const { status, body } = await call('POST', '/rules', values);
    expect(status, JSON.stringify(body)).toBe(201);
    return body;
  };
  const list = async (): Promise<RuleItem[]> => (await call('GET', '/rules')).body;

  interface Row {
    /** Null for an entry by hand. */
    text: string | null;
    payee?: string;
    amount?: number;
  }
  /** A transaction that is there, and what is offered once it has this category. */
  const plan = async ({ text, payee = 'Maple Bean', amount = -450 }: Row, categoryId: string) => {
    const known = db.query.payees.findFirst({
      where: (p, { eq }) => eq(p.nameKey, nameKey(payee)),
    });
    const payeeId = known.sync()?.id ?? addPayee(db, payee).id;
    const { id } = addTransaction(db, { accountId, amount, payeeId, originalDescription: text });
    const { status, body } = await call('GET', offerOf(id, categoryId));
    expect(status).toBe(200);
    return body as RuleOffer | null;
  };
  /** The same, and says yes to it, as the app does. */
  const accept = async (row: Row, categoryId: string) => {
    const offer = await plan(row, categoryId);
    if (offer?.kind === 'add') await add(offer.rule);
    if (offer?.kind === 'change') {
      const { rule, actions } = offer;
      const json = { actions, version: rule.version };
      expect((await call('PATCH', `/rules/${rule.id}`, json)).status).toBe(200);
    }
    return offer;
  };
  /** What an import makes of a row with this text, whatever it takes for the payee. */
  const bring = async (
    originalDescription: string,
    names: (string | null)[] = [originalDescription, null, 'Maple Bean'],
    more: Partial<DraftTransaction> = {},
  ) => {
    const drafts = names.map(
      (payeeName): DraftTransaction => ({
        ...{ accountId, date: '2026-03-10', amount: -700, status: 'cleared', tagIds: [] },
        ...{ originalDescription, payeeName, ...more },
      }),
    );
    await emit('import.normalise', { db, drafts });
    return drafts;
  };
  /** The categories of those rows, each once. */
  const broughtIn = async (...row: Parameters<typeof bring>) => [
    ...new Set((await bring(...row)).map((draft) => draft.categoryId ?? null)),
  ];
  const enter = async (payeeName: string): Promise<Transaction> => {
    const json = { accountId, date: '2026-03-10', amount: -300, payeeName };
    return (await call('POST', '/transactions', json)).body;
  };
  return {
    ...{ db, call, accountId, other, coffee, dining, transit },
    ...{ add, list, plan, accept, bring, broughtIn, enter },
  };
}

const text = 'MAPLE BEAN #118';
const naming = (word: string, actions: object = {}) => ({
  conditions: looksFor('original', 'contains', word),
  actions: { payeeName: 'Maple Bean', ...actions },
});

describe('after “Always”, the next import', () => {
  it('has the category, when a rule gives the payee its name', async () => {
    const { coffee, dining, add, accept, plan, bring, list } = open();
    const rule = await add(naming('maple', { categoryId: coffee }));
    expect(await accept({ text }, dining)).toMatchObject({
      ...{ kind: 'change', rule: { id: rule.id }, givesPayee: true },
    });
    const row = { categoryId: dining, payeeName: 'Maple Bean' };
    expect(await bring('MAPLE BEAN 0417')).toMatchObject([row, row, row]);
    expect(await list()).toMatchObject([
      { id: rule.id, actions: { payeeName: 'Maple Bean', categoryId: dining } },
    ]);
    expect(await plan({ text }, dining), 'nothing more to offer').toBeNull();
  });

  it('has it when a rule for the payee stands above the one that names it', async () => {
    const { coffee, dining, add, accept, plan, broughtIn, list } = open();
    await add(naming('maple'));
    // The payee rule of an earlier yes after an entry by hand.
    expect(await accept({ text: null }, coffee)).toMatchObject({ kind: 'add' });
    expect((await list()).map(({ actions }) => actions)).toEqual([
      { categoryId: coffee },
      { payeeName: 'Maple Bean' },
    ]);
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'add' });
    expect(await broughtIn(text)).toEqual([dining]);
    expect(await plan({ text }, dining)).toBeNull();
  });

  it('has it after two yeses and no other rules', async () => {
    const { coffee, dining, accept, broughtIn } = open();
    await accept({ text }, coffee);
    await accept({ text: null }, coffee);
    await accept({ text }, dining);
    expect(await broughtIn(text)).toEqual([dining]);
  });

  it('has it when the import cleans the name to another one than the text', async () => {
    const { dining, accept, broughtIn, list } = open();
    const row = { text: 'STUDIO 54', payee: 'Studio 54' };
    expect(await accept(row, dining)).toMatchObject({
      ...{ kind: 'add', rule: { conditions: looksFor('original', 'contains', 'STUDIO') } },
    });
    expect(await broughtIn('STUDIO 54', ['Studio', 'Studio 54', null])).toEqual([dining]);
    expect(await list()).toHaveLength(1);
  });

  it('promises nothing about other texts of that payee', async () => {
    const { coffee, dining, add, plan, accept, broughtIn } = open();
    await add(naming('mb*', { categoryId: coffee }));
    const row = { text: 'MAPLE BEAN', payee: 'Maple Bean' };
    expect(await plan(row, dining)).toMatchObject({
      ...{ kind: 'add', rule: { conditions: { payee: { field: 'original' } } } },
    });
    await accept(row, dining);
    expect(await broughtIn('MAPLE BEAN')).toEqual([dining]);
    expect(await broughtIn('MB*0417')).toEqual([coffee]);
  });

  it('has it when a rule above the naming one decides on the category', async () => {
    const { coffee, dining, add, accept, bring, list } = open();
    await add({
      conditions: looksFor('original', 'contains', 'bean'),
      actions: { categoryId: coffee },
    });
    await add(naming('maple', { categoryId: coffee }));
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'add', rule: { place: 'first' } });
    const row = { categoryId: dining, payeeName: 'Maple Bean' };
    expect(await bring(text)).toMatchObject([row, row, row]);
    expect(await list()).toHaveLength(3);
  });

  it('has it for every amount, also when a rule above looks at that', async () => {
    const { coffee, dining, add, accept, broughtIn } = open();
    const amount = { direction: 'out', compare: { is: 'less', value: 400 } };
    await add({ conditions: { amount }, actions: { categoryId: coffee } });
    await add(naming('maple', { categoryId: coffee }));
    // The rule above does not find this one, but it would find a smaller one.
    expect(await accept({ text, amount: -450 }, dining)).toMatchObject({ kind: 'add' });
    expect(await broughtIn(text, [text], { amount: -100 })).toEqual([dining]);
  });

  it('says which rule for some amounts or accounts no longer decides', async () => {
    const { coffee, dining, transit, accountId, other, add, plan } = open();
    const amount = { direction: 'out', compare: { is: 'greater', value: 10_000 } };
    const maple = looksFor('original', 'contains', 'maple');
    const rule = (name: string, conditions: object, categoryId = transit, more: object = {}) =>
      add({ name, conditions, actions: { categoryId }, ...more });
    await rule('Large', { ...maple, amount });
    await rule('Other card', { ...maple, accountIds: [other] });
    await rule('The same category', { ...maple, amount }, dining);
    await rule('Off', { ...maple, amount }, transit, { enabled: false });
    await rule('Another text', { ...looksFor('original', 'contains', 'quay'), amount });
    await rule('For all', maple, coffee);
    await rule('Never got a turn', { ...maple, accountIds: [accountId, other] });
    const offer = await plan({ text }, dining);
    expect(offer).toMatchObject({ kind: 'add', over: [{ name: 'Large' }, { name: 'Other card' }] });
  });

  it('says which rule for some amounts no longer keeps these without a category', async () => {
    const { coffee, dining, add, accept, broughtIn } = open();
    const amount = { direction: 'out', compare: { is: 'greater', value: 10_000 } };
    const maple = looksFor('original', 'contains', 'maple');
    const actions = { reviewed: true };
    await add({
      name: 'Look first',
      conditions: { ...maple, amount },
      actions,
      stopProcessing: true,
    });
    await add({ name: 'Goes on', conditions: { ...maple, amount }, actions });
    await add({ name: 'For all', conditions: maple, actions: { categoryId: coffee } });
    const large = { amount: -20_000 };
    expect(await broughtIn(text, undefined, large)).toEqual([null]);
    const over = [{ name: 'Look first', actions, isLimited: true, isUnsure: false }];
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'add', over });
    expect(await broughtIn(text, undefined, large)).toEqual([dining]);
  });

  it('says which one may no longer decide, when its pattern fits no name known by now', async () => {
    const { coffee, dining, transit, add, accept, broughtIn } = open();
    const amount = { direction: 'out', compare: { is: 'greater', value: 10_000 } };
    const rule = (name: string, pattern: string, categoryId: string) =>
      add({
        name,
        conditions: { ...looksFor('payee', 'regex', pattern), amount },
        actions: { categoryId },
      });
    await rule('A new name', '^maple nook$', transit);
    // For any amount, but it does not find the names known by now either.
    await add({
      name: 'A new name, any amount',
      conditions: looksFor('payee', 'regex', '^maple nook$'),
      actions: { categoryId: coffee },
    });
    await rule('The same pattern below it', '^maple nook$', transit);
    await rule('Fits a word', '^b\\w+n$', transit);
    await rule('Another shop', '^netflix$', transit);
    await rule('This name', '^maple bean$', transit);
    await rule('The same category', '^maple nook$', dining);
    await add({
      conditions: looksFor('original', 'contains', 'maple'),
      actions: { categoryId: coffee, reviewed: true },
    });
    await rule('Never got a turn', '^maple bean$', transit);
    const large = [text, ['Maple Nook'], { amount: -20_000 }] as const;
    expect(await broughtIn(large[0], [...large[1]], large[2])).toEqual([transit]);
    expect(await accept({ text }, dining)).toMatchObject({
      kind: 'add',
      over: [
        { name: 'A new name', isLimited: true, isUnsure: true },
        { name: 'A new name, any amount', isLimited: false, isUnsure: true },
        { name: 'Fits a word', isLimited: true, isUnsure: true },
        { name: 'This name', isLimited: true, isUnsure: false },
      ],
    });
    expect(await broughtIn(large[0], [...large[1]], large[2])).toEqual([dining]);
  });

  it('names no rule that decides on none of these now', async () => {
    const { db, call, coffee, dining, transit, add, plan } = open();
    const above = (value: number) => ({ direction: 'out', compare: { is: 'greater', value } });
    const maple = looksFor('original', 'contains', 'maple');
    const gone = addAccount(db, { name: 'Gone' }).id;
    const rule = (name: string, conditions: object, more: object = {}) =>
      add({
        name,
        conditions: { ...maple, ...conditions },
        actions: { categoryId: transit },
        ...more,
      });
    await rule('For an account that is gone', { accountIds: [gone] });
    const actions = { reviewed: true };
    await rule('Large', { amount: above(10_000) });
    await rule('The same once more', { amount: above(10_000) });
    await rule('Within the first', { amount: above(20_000) }, { actions: { categoryId: coffee } });
    await rule('Partly within the first', { amount: above(5000) });
    await rule('Stops for nothing', { amount: above(3000) }, { actions, stopProcessing: true });
    const response = await call('DELETE', `/accounts/${gone}`, { name: 'Gone' });
    expect(response.status).toBeLessThan(300);
    expect(await plan({ text }, dining)).toMatchObject({
      kind: 'add',
      over: [{ name: 'Large' }, { name: 'Partly within the first' }],
    });
  });

  it('has it below a pattern that fits a name no one knows yet', async () => {
    const { coffee, dining, add, accept, broughtIn } = open();
    await add({
      conditions: looksFor('payee', 'regex', '^maple'),
      actions: { categoryId: coffee },
    });
    await add({ ...naming('maple'), actions: { payeeName: 'The Corner' } });
    const row = { text: 'SQ *MAPLE BEAN 22', payee: 'The Corner' };
    expect(await accept(row, dining)).toMatchObject({ kind: 'add' });
    expect(await broughtIn(row.text)).toEqual([dining]);
  });

  it('leaves alone a pattern, which a large import may leave out', async () => {
    const { coffee, dining, add, accept } = open();
    const conditions = looksFor('original', 'regex', 'maple');
    await add({ conditions, actions: { payeeName: 'Maple Bean', categoryId: coffee } });
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'add' });
  });

  it('is not promised for an import without a text, whose next one has no payee', async () => {
    const { db, call, accountId, dining } = open();
    const payeeId = addPayee(db, 'Maple Bean').id;
    const values = { accountId, fileName: 'a.csv', source: 'file', status: 'committed' } as const;
    const batch = db.insert(importBatches).values(values).returning().get();
    const { id } = addTransaction(db, {
      accountId,
      amount: -450,
      payeeId,
      importBatchId: batch.id,
    });
    expect((await call('GET', offerOf(id, dining))).body).toEqual({ kind: 'form' });
  });

  it('has it once more when that changes, with one rule for each text', async () => {
    const { coffee, dining, accept, broughtIn, list } = open();
    for (const categoryId of [dining, coffee, dining]) {
      await accept({ text }, categoryId);
      expect(await broughtIn('MAPLE BEAN 0417 QUAY')).toEqual([categoryId]);
    }
    expect(await list()).toHaveLength(1);
  });

  it('has it with the name that an alias gives', async () => {
    const { db, coffee, dining, add, accept, broughtIn } = open();
    const payeeId = addPayee(db, 'Corner Shop').id;
    db.insert(payeeAliases).values({ payeeId, match: 'contains', pattern: 'BEAN' }).run();
    await add({
      conditions: looksFor('payee', 'exact', 'Corner Shop'),
      actions: { categoryId: coffee },
    });
    await add(naming('maple', { categoryId: coffee }));
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'add' });
    expect(await broughtIn(text, ['Corner Shop', text])).toEqual([dining]);
  });
});

describe('“Always” leaves other rules as they are', () => {
  it.each([
    ['is off', { enabled: false, actions: { payeeName: 'Old Maple' } }],
    ['is off, with nothing else to it', { enabled: false }],
    ['stops the others', { stopProcessing: true }],
    ['does more than give a category', { actions: { addNote: 'Beans' } }],
    ['looks at the amount too', { conditions: { amount: { direction: 'out' } } }],
  ])('when the one for this text %s', async (_, values: Record<string, unknown>) => {
    const { coffee, dining, add, accept, list, broughtIn } = open();
    const { actions = {}, conditions = {}, ...rest } = values as Record<string, object>;
    const rule = await add({
      conditions: { ...looksFor('original', 'contains', 'MAPLE', 'BEAN'), ...conditions },
      actions: { categoryId: coffee, ...actions },
      ...rest,
    });
    const { id } = await add(naming('bean #'));
    await accept({ text }, dining);
    const others = (await list()).slice(-2);
    expect(others, 'neither changed nor moved').toMatchObject([rule, { id }]);
    expect(await broughtIn(text)).toEqual([dining]);
  });

  it('but finds its own again below one that is off', async () => {
    const { coffee, dining, add, accept, list } = open();
    const conditions = looksFor('original', 'contains', 'MAPLE', 'BEAN');
    await add({ conditions, actions: { categoryId: coffee }, enabled: false });
    const own = await add({ conditions, actions: { categoryId: coffee } });
    expect(await accept({ text }, dining)).toMatchObject({ kind: 'change', rule: { id: own.id } });
    expect(await list()).toHaveLength(2);
  });

  it('when the one that names the payee does more, or stops the others', async () => {
    for (const more of [{ stopProcessing: true }, { actions: { reviewed: true } }]) {
      const { coffee, dining, add, accept, list } = open();
      const own = naming('maple', { categoryId: coffee });
      const rule = await add({ ...own, ...more, actions: { ...own.actions, ...more.actions } });
      expect(await accept({ text }, dining)).toMatchObject({ kind: 'add' });
      expect((await list())[1]).toEqual(rule);
    }
  });
});

describe('after “Always” on an entry by hand', () => {
  it('has the next entry the category, after one yes, whatever names the payee', async () => {
    const { coffee, dining, add, plan, accept, enter, list, broughtIn } = open();
    await add({
      conditions: looksFor('original', 'contains', 'bean'),
      actions: { categoryId: coffee },
    });
    const named = [];
    for (const word of ['maple', 'mb*', 'bean']) {
      named.push(await add(naming(word, { categoryId: coffee })));
    }
    expect(await accept({ text: null }, dining)).toMatchObject({
      kind: 'add',
      rule: { conditions: looksFor('payee', 'exact', 'Maple Bean'), applyToManual: true },
    });
    expect(await enter('Maple Bean')).toMatchObject({ categoryId: dining });
    expect(await plan({ text: null }, dining)).toBeNull();
    // Nothing was said about imports, and the rules for those are as they were.
    expect((await list()).slice(2)).toEqual(named);
    expect(await broughtIn('MB*0417', ['MB*0417'])).toEqual([coffee]);
  });

  it('leaves a rule alone that writes the payee another way, as it is for others too', async () => {
    const { coffee, dining, add, accept, enter, list } = open();
    const rule = await add({
      conditions: looksFor('payee', 'contains', 'maple'),
      actions: { payeeName: 'Café Maple', categoryId: coffee },
      applyToManual: true,
    });
    expect(await accept({ text: null, payee: 'Cafe Maple' }, dining)).toMatchObject({
      kind: 'add',
    });
    expect((await list()).at(-1)).toEqual(rule);
    expect(await enter('Cafe Maple')).toMatchObject({ categoryId: dining });
    expect(await enter('Maple Street')).toMatchObject({ categoryId: coffee });
  });

  it('says which rules for imports no longer decide on those with this name', async () => {
    const { coffee, dining, transit, add, accept, broughtIn } = open();
    const amount = { direction: 'out', compare: { is: 'greater', value: 10_000 } };
    const maple = looksFor('payee', 'exact', 'maple bean');
    const rule = (name: string, conditions: object, categoryId: string, more: object = {}) =>
      add({ name, conditions, actions: { categoryId }, ...more });
    await rule('Large', { ...maple, amount }, transit);
    await rule('Another name', { ...looksFor('payee', 'regex', '^maple nook$'), amount }, transit);
    await rule('Imports', looksFor('payee', 'regex', '^maple'), coffee);
    const sizes = [-20_000, -300];
    const imported = async () =>
      (
        await Promise.all(sizes.map((size) => broughtIn('X', ['Maple Bean'], { amount: size })))
      ).flat();
    expect(await imported()).toEqual([transit, coffee]);
    expect(await accept({ text: null }, dining)).toMatchObject({
      kind: 'add',
      over: [
        { name: 'Large', isLimited: true, isUnsure: false },
        { name: 'Imports', isLimited: false, isUnsure: false },
      ],
    });
    expect(await imported()).toEqual([dining, dining]);
  });

  it('does not name the rule for entries by hand that gave it the category', async () => {
    const { coffee, dining, add, plan } = open();
    await add({
      conditions: looksFor('payee', 'contains', 'maple'),
      actions: { categoryId: coffee },
      applyToManual: true,
    });
    expect(await plan({ text: null }, dining)).toMatchObject({ kind: 'add', over: [] });
  });

  it('changes the rule for that payee, but only one for entries by hand', async () => {
    const { coffee, dining, transit, add, accept, enter, list } = open();
    const conditions = looksFor('payee', 'exact', 'maple bean');
    await add({ conditions, actions: { categoryId: coffee } });
    expect(await accept({ text: null }, dining)).toMatchObject({ kind: 'add' });
    expect(await accept({ text: null }, transit)).toMatchObject({
      kind: 'change',
      givesPayee: false,
    });
    expect(await enter('Maple Bean')).toMatchObject({ categoryId: transit });
    expect((await list()).map(({ actions }) => actions?.categoryId)).toEqual([transit, coffee]);
  });

  it('says that the changed rule files imports with this name too, but only if it does', async () => {
    const { coffee, dining, transit, add, accept, broughtIn } = open();
    const conditions = looksFor('payee', 'exact', 'maple bean');
    await add({ conditions, actions: { categoryId: coffee }, applyToManual: true });
    const row = { text: null };
    const imported = () => broughtIn('POS 12', ['Maple Bean'], { amount: -20_000 });
    expect(await accept(row, dining)).toMatchObject({ kind: 'change', filesImports: true });
    expect(await imported()).toEqual([dining]);
    // Above it, for some amounts, and not for entries by hand.
    const amount = { direction: 'out', compare: { is: 'greater', value: 10_000 } };
    await add({
      conditions: { ...conditions, amount },
      actions: { categoryId: coffee },
      place: 'first',
    });
    expect(await accept(row, transit)).toMatchObject({ kind: 'change', filesImports: false });
    expect(await imported()).toEqual([coffee]);
  });

  it.each([
    ['gives another category', false],
    ['only stops the others', true],
  ])('does not say so when a rule above for the bank text %s', async (_, stops) => {
    const { coffee, dining, transit, add, accept, broughtIn } = open();
    await add({
      conditions: looksFor('original', 'contains', 'pos'),
      actions: stops ? { reviewed: true } : { categoryId: transit },
      stopProcessing: stops,
    });
    const conditions = looksFor('payee', 'exact', 'maple bean');
    await add({ conditions, actions: { categoryId: coffee }, applyToManual: true });
    const offer = await accept({ text: null }, dining);
    expect(offer).toMatchObject({ kind: 'change', filesImports: false });
    expect(await broughtIn('POS 12', ['Maple Bean'])).toEqual([stops ? null : transit]);
  });

  it.each([
    ['cannot find that name', '^pos', true],
    ['finds it', '^maple', false],
  ])('says so or not when a pattern above %s', async (_, pattern, filesImports) => {
    const { coffee, dining, transit, add, accept, broughtIn } = open();
    await add({
      conditions: looksFor('payee', 'regex', pattern),
      actions: { categoryId: transit },
    });
    const conditions = looksFor('payee', 'exact', 'maple bean');
    await add({ conditions, actions: { categoryId: coffee }, applyToManual: true });
    expect(await accept({ text: null }, dining)).toMatchObject({ kind: 'change', filesImports });
    expect(await broughtIn('X', ['Maple Bean'])).toEqual([filesImports ? dining : transit]);
  });

  it('still knows that rule after the payee was renamed, but not one for others too', async () => {
    const { db, coffee, dining, add, plan } = open();
    const payee = { field: 'payee', match: 'exact', groups: [['Old Maple'], ['Maple Bean']] };
    const rule = await add({
      conditions: { payee },
      actions: { categoryId: coffee },
      applyToManual: true,
    });
    expect(await plan({ text: null }, dining)).toMatchObject({
      kind: 'change',
      rule: { id: rule.id },
    });
    addPayee(db, 'Old Maple');
    expect(await plan({ text: null }, dining)).toMatchObject({ kind: 'add' });
  });
});

it('promises nothing when no rule was found that does it', async () => {
  const { db, dining, plan } = open();
  const filler = { name: 'R', conditions: {}, actions: {} };
  db.insert(rules)
    .values(Array.from({ length: 300 }, () => filler))
    .run();
  // There is no room for another rule.
  expect(await plan({ text }, dining)).toEqual({ kind: 'form' });
});

it('is no offer for a split, a transfer or what has no payee', async () => {
  const { db, call, accountId, other, dining } = open();
  addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' });
  const make = (more: object = {}) =>
    addTransaction(db, { accountId, amount: -500, originalDescription: text, ...more }).id;
  const payeeId = addPayee(db, 'Maple Bean').id;
  const linked = make({ payeeId });
  const into = addTransaction(db, { accountId: other, amount: 500 }).id;
  expect((await call('POST', '/transfers', { lineIds: [linked, into] })).status).toBe(200);
  const split = make({ payeeId, parts: [{ amount: -200 }, { amount: -300 }] });
  for (const transactionId of [linked, split, make()]) {
    const { body } = await call('GET', offerOf(transactionId, dining));
    expect(body).toBeNull();
  }
});

// In parts, because all of them in one test can take longer than one may on a busy machine.
it.each([1, 2, 3, 4, 5])(
  'keeps every promise it makes, whatever rules there are: part %i',
  async (part) => {
    const random = randomFor(`offers ${part}`);
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
    const maybe = <T extends object>(chance: number, values: () => T) =>
      random() < chance ? values() : {};
    const { db, accountId, other, coffee, dining, transit, add, list, accept, bring, enter } =
      open();
    const texts = ['MAPLE BEAN #118', 'MB*0417', 'STUDIO 54', 'BEAN', '4411 88-2', 'CAFE-7 QUAY'];
    const names = ['Maple Bean', 'Studio', 'Studio 54', 'Bean', 'Cafe', 'Old Maple'];
    for (const name of names.slice(0, 5)) addPayee(db, name);
    const words = ['maple', 'bean', 'mb*', 'studio', 'cafe', '4411', 'quay', '1'];
    const categories = [coffee, dining, transit];
    const allNames = [...names, ...words];
    const entry = {
      ...{ categoryId: null, tagIds: [], notes: null, reviewed: false, manualFields: [] },
      ...{ excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] },
      isLinked: false,
    };
    const seen = { add: 0, change: 0, form: 0, none: 0, over: 0 };

    for (let round = 0; round < 50; round++) {
      db.delete(rules).run();
      for (let count = Math.floor(random() * 6); count > 0; count--) {
        const field = pick(['original', 'payee'] as const);
        const match = pick(['contains', 'exact', 'starts_with']);
        const word = match === 'contains' ? pick(words) : pick(field === 'payee' ? names : texts);
        await add({
          name: `Rule ${count}`,
          conditions: {
            ...looksFor(field, match, word),
            ...maybe(0.35, () => ({ accountIds: [pick([accountId, other])] })),
            ...maybe(0.35, () => ({
              amount: { direction: 'out', compare: { is: 'less', value: pick([300, 600]) } },
            })),
          },
          actions: {
            reviewed: true,
            ...maybe(0.6, () => ({ reviewed: undefined, categoryId: pick(categories) })),
            ...maybe(0.4, () => ({ reviewed: undefined, payeeName: pick(names) })),
          },
          ...{ enabled: random() < 0.8, stopProcessing: random() < 0.15 },
          ...{ applyToManual: random() < 0.4 },
        });
      }
      // Several yeses one after another, as they are what the next one finds.
      for (let yes = 0; yes < 3; yes++) {
        const row = {
          text: pick([...texts, null]),
          payee: pick(names),
          amount: -pick([200, 450, 900]),
        };
        const categoryId = pick(categories);
        const before = readBook(db);
        const stored = await list();
        const offer = await accept(row, categoryId);
        seen[offer?.kind ?? 'none']++;
        const where = `round ${round}: ${JSON.stringify([row, offer])}`;
        if (offer?.kind === 'add') {
          // Those that gave another category somewhere, tried one by one.
          const lost = (payees: (string | null)[], isManual: boolean) =>
            payees.flatMap((payeeName) =>
              [-200, -450, -900, 450].flatMap((amount) =>
                [accountId, other].flatMap((id) => {
                  const next = { ...entry, payeeName, amount, accountId: id, isManual };
                  const outcome = runRules(before, { ...next, originalDescription: row.text });
                  const rule = stored.find((one) => one.id === outcome?.by.category);
                  if (!rule || rule.actions?.categoryId === categoryId) return [];
                  const { accountIds, amount: limit } = rule.conditions ?? {};
                  const isExpected = row.text !== null || rule.applyToManual;
                  return accountIds || limit || !isExpected ? [rule.name] : [];
                }),
              ),
            );
          const inText = (name: string) => row.text?.toLowerCase().includes(name.toLowerCase());
          const certain = [row.payee, ...(row.text ? [row.text, null] : [])];
          const names = [...certain, ...allNames.filter(inText)];
          const all = [...lost(names, row.text === null), ...lost(names, false)];
          const named = offer.over.filter(({ actions }) => actions?.categoryId);
          expect([...new Set(named.map(({ name }) => name))].toSorted(), where).toEqual(
            [...new Set(all)].toSorted(),
          );
          seen.over += named.length;
        }
        if (offer?.kind === 'form') continue;
        if (row.text === null) {
          const { categoryId: found } = await enter(row.payee);
          if (offer) expect(found, where).toBe(categoryId);
          continue;
        }
        // Without an offer it is only known of the same amount.
        for (const amount of offer ? [-200, -450, -900, 450] : [row.amount]) {
          const accounts = offer ? [accountId, other] : [accountId];
          for (const id of accounts) {
            const given = [
              row.text,
              row.payee,
              null,
              ...names.filter((name) => row.text?.includes(name.toUpperCase())),
            ];
            const drafts = await bring(row.text, given, { amount, accountId: id });
            for (const draft of drafts) expect(draft.categoryId, where).toBe(categoryId);
          }
        }
      }
    }
    for (const kind of ['add', 'change', 'none', 'over'] as const)
      expect(seen[kind], kind).toBeGreaterThan(4);
    expect(seen.form, 'a new rule always finds these').toBe(0);
  },
);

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
