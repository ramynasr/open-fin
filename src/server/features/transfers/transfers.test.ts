import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import {
  payees,
  transactions as table,
  transferRejections,
  transfers,
} from '../../../db/schema/index.ts';
import { addDays, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { Transaction } from '../../../shared/transactions.ts';
import type {
  TransferCandidate,
  TransferSuggestions,
  TransferUndo,
} from '../../../shared/transfers.ts';
import { fillFromDraft } from '../../lib/drafts.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  heardDuring,
  testApp,
} from '../../lib/testing.ts';
import { createTransaction, updateEach, updateTransactions } from '../../lib/transactions.ts';
import { readLinked } from '../transactions/links.ts';
import { linkLines } from './link.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
let everyday: string;
let savings: string;
let card: string;
let dollars: string;
let food: string;
let move: string;
let payment: string;
beforeEach(() => {
  ({ db, app } = testApp());
  everyday = addAccount(db, { name: 'Everyday' }).id;
  savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
  dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  food = addCategory(db, 'Food').id;
  move = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
  const paid = { kind: 'transfer', systemKey: 'card_payment', parentId: move } as const;
  payment = addCategory(db, 'Card payment', paid).id;
});

async function call<T = Transaction>(method: string, path: string, json?: object, status = 200) {
  const response = await app.request(`/api/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: json && JSON.stringify(json),
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text || 'null') as T;
}
const add = (accountId: string, amount: number, more: object = {}) =>
  addTransaction(db, { accountId, amount, ...more }).id;
const read = (id: string) => call('GET', `transactions/${id}`);
const change = async <T = Transaction>(id: string, json: object, status = 200) => {
  const { amount, parts } = await read(id);
  const partsBefore = parts.map(({ id, amount }) => ({ id, amount }));
  const seen = 'parts' in json && { amountBefore: amount, partsBefore };
  return call<T>('PATCH', `transactions/${id}`, { ...seen, ...json }, status);
};
const refused = async (id: string, json: object) =>
  (await change<{ error: { code: string } }>(id, json, 422)).error.code;
const link = (a: string, b: string) => call<TransferUndo>('POST', 'transfers', { lineIds: [a, b] });
const notLinked = async (a: string, b: string) => {
  const answer = call<{ error: { code: string } }>;
  return (await answer('POST', 'transfers', { lineIds: [a, b] }, 422)).error.code;
};
const setCurrency = (id: string, currency: string) =>
  call('PATCH', `accounts/${id}`, { currency, currencyConfirmed: true });
const pairs = () =>
  db
    .select({ out: transfers.outTransactionId, in: transfers.inTransactionId })
    .from(transfers)
    .all();
const leftOut = { excludeFromPlan: true, excludeFromReports: true };
const otherSideOf = async ({ transfer }: { transfer: Transaction['transfer'] }) =>
  read(transfer?.transactionId ?? '');

describe('adding the other side', () => {
  const entered = { date: '2026-03-03', payeeName: 'Rainy days' };

  it('comes with a new transaction, on the same day and out of the plan and reports', async () => {
    let made: Transaction | undefined;
    const heard = await heardDuring(async () => {
      const json = { ...entered, accountId: everyday, amount: -5000, status: 'pending' };
      made = await call('POST', 'transactions', { ...json, transfer: { accountId: savings } }, 201);
    });
    const out = made as unknown as Transaction;
    const into = await otherSideOf(out);
    expect(out).toMatchObject({ categoryId: move, ...leftOut, transfer: { accountId: savings } });
    expect(into).toMatchObject({
      ...entered,
      accountId: savings,
      amount: 5000,
      status: 'pending',
      reviewed: true,
      categoryId: move,
      ...leftOut,
      transfer: { transactionId: out.id, accountId: everyday },
    });
    expect(pairs()).toEqual([{ out: out.id, in: into.id }]);
    expect(heard).toEqual([[out.id, into.id].toSorted()]);
  });

  it('works for money that comes in, and for a transaction that is there', async () => {
    const id = add(savings, 700, { categoryId: food });
    const into = await change(id, { amount: 800, transfer: { accountId: everyday } });
    expect(into).toMatchObject({ amount: 800, categoryId: move, ...leftOut });
    expect(await otherSideOf(into)).toMatchObject({ accountId: everyday, amount: -800 });
    expect(pairs()).toEqual([{ out: into.transfer?.transactionId, in: id }]);
  });

  it('is a card payment when the money goes to a card', async () => {
    const paid = await change(add(everyday, -900), { transfer: { accountId: card } });
    expect(paid.categoryId).toBe(payment);
    expect((await otherSideOf(paid)).categoryId).toBe(payment);
    const cash = await change(add(card, -900), { transfer: { accountId: everyday } });
    expect(cash.categoryId).toBe(move);
  });

  it('keeps a transfer category and exclusions that were chosen', async () => {
    const own = addCategory(db, 'To Robin', { kind: 'transfer' }).id;
    const chosen = { categoryId: own, excludeFromPlan: false };
    const row = await change(add(everyday, -900), { ...chosen, transfer: { accountId: savings } });
    expect(row).toMatchObject({ ...chosen, excludeFromReports: true });
  });

  it('needs an amount of its own in another currency', async () => {
    const id = add(everyday, -1000);
    expect(await refused(id, { transfer: { accountId: dollars } })).toBe('needs_amount');
    expect(await refused(id, { transfer: { accountId: dollars, amount: -730 } })).toBe(
      'same_direction',
    );
    expect(await refused(id, { transfer: { accountId: savings, amount: 999 } })).toBe(
      'other_amount',
    );
    expect(await refused(id, { transfer: { accountId: everyday } })).toBe('same_account');
    // Nothing is left of what was refused.
    expect(db.select().from(table).all()).toHaveLength(1);
    const row = await change(id, { transfer: { accountId: dollars, amount: 730 } });
    expect(await otherSideOf(row)).toMatchObject({ amount: 730, accountId: dollars });
  });

  it('takes the payee and the status of a split for the other side of a part', async () => {
    const values = { ...entered, accountId: everyday, amount: -300, status: 'pending' };
    const parts = [{ amount: -100, transfer: { accountId: savings } }, { amount: -200 }];
    const split = await call('POST', 'transactions', { ...values, parts }, 201);
    const other = await otherSideOf(split.parts[0] as Transaction);
    expect(other).toMatchObject({ ...entered, status: 'pending', amount: 100 });
  });

  it('links parts once the split is in its new account and on its new day', async () => {
    const split = await read(
      add(everyday, -300, { parts: [{ amount: -100 }, { amount: -200, categoryId: food }] }),
    );
    const [a, b] = split.parts as [Transaction, Transaction];
    const to = (transfer: object) => [
      { id: a.id, amount: -100, transfer },
      { id: b.id, amount: -200 },
    ];
    expect(await refused(split.id, { accountId: card, parts: to({ accountId: card }) })).toBe(
      'same_account',
    );
    expect(pairs()).toEqual([]);
    // The same as for a whole transaction, a line that is there already keeps its day.
    const there = add(everyday, 100, { date: '2026-03-08' });
    const moved = await change(split.id, {
      accountId: card,
      date: '2026-03-12',
      parts: to({ lineId: there }),
    });
    expect(moved).toMatchObject({ accountId: card, date: '2026-03-12' });
    expect(moved.parts[0]?.transfer).toMatchObject({ transactionId: there, accountId: everyday });
    expect((await read(there)).date).toBe('2026-03-08');
  });

  it('links parts of a split, new ones and those that are there', async () => {
    const parts = [
      { amount: -100, transfer: { accountId: savings } },
      { amount: -200, categoryId: food },
      { amount: -300, transfer: { accountId: card } },
    ];
    const values = { date: '2026-03-03', accountId: everyday, amount: -600 };
    const split = await call('POST', 'transactions', { ...values, parts }, 201);
    expect(split.parts.map(({ transfer }) => transfer?.accountId)).toEqual([
      savings,
      undefined,
      card,
    ]);
    const [a, b, c] = split.parts as [Transaction, Transaction, Transaction];
    expect(await otherSideOf(a)).toMatchObject({
      amount: 100,
      transfer: { transactionId: split.id, partId: a.id },
    });
    const changed = await change(split.id, {
      amount: -700,
      parts: [
        { id: a.id, amount: -100 },
        { id: b.id, amount: -200, transfer: { accountId: savings } },
        { id: c.id, amount: -300 },
        { amount: -100, transfer: { accountId: card } },
      ],
    });
    expect(changed.parts.map(({ transfer }) => transfer?.accountId)).toEqual([
      savings,
      savings,
      card,
      card,
    ]);
    expect(await otherSideOf(changed.parts[3] as Transaction)).toMatchObject({ amount: 100 });
  });
});

describe('linking two transactions', () => {
  it('takes them in any order, and makes both transfers', async () => {
    const [into, out] = [add(savings, 500, { date: '2026-03-12' }), add(everyday, -500)];
    const heard = await heardDuring(() => link(into, out));
    expect(pairs()).toEqual([{ out, in: into }]);
    expect(await read(out)).toMatchObject({ categoryId: move, ...leftOut, date: '2026-03-10' });
    expect(await read(into)).toMatchObject({ categoryId: move, ...leftOut, date: '2026-03-12' });
    expect(heard).toEqual([[into, out].toSorted()]);
  });

  it('refuses what cannot be the two sides of one move', async () => {
    const out = add(everyday, -500);
    const split = await read(add(savings, 500, { parts: [{ amount: 200 }, { amount: 300 }] }));
    for (const [other, code] of [
      [add(everyday, 500), 'same_account'],
      [add(savings, -500), 'same_direction'],
      [add(savings, 0), 'same_direction'],
      [add(savings, 501), 'other_amount'],
      [split.id, 'split_side'],
      [newId(), 'missing_side'],
      [add(savings, 500, { deletedAt: '2026-03-11T00:00:00.000Z' }), 'missing_side'],
    ] as const) {
      expect(await notLinked(out, other)).toBe(code);
    }
    await link(out, add(savings, 500));
    expect(await notLinked(out, add(savings, 500))).toBe('already_linked');
    expect(pairs()).toHaveLength(1);
  });

  it('says that two amounts differ, and what to do about it', async () => {
    const lineIds = [add(everyday, -4000), add(savings, 4567)];
    const { error } = await call<{ error: { message: string } }>(
      'POST',
      'transfers',
      { lineIds },
      422,
    );
    expect(error.message).toBe(
      'The two amounts differ. In one currency, the two sides of a transfer must match. Correct one of the amounts first.',
    );
  });

  it('links two currencies whatever the amounts are', async () => {
    await link(add(everyday, -1000), add(dollars, 731));
    expect(pairs()).toHaveLength(1);
  });

  it('lets a new link take the place of one whose other side is deleted', async () => {
    const [out, first, second] = [add(everyday, -500), add(savings, 500), add(savings, 500)];
    await link(out, first);
    await call('DELETE', `transactions/${first}`, undefined, 204);
    await link(out, second);
    expect(pairs()).toEqual([{ out, in: second }]);
    const back = await call('POST', `transactions/${first}/restore`);
    expect(back).toMatchObject({ transfer: null });
  });
});

describe('taking back a link', () => {
  const stored = (id: string) => db.select().from(table).where(eq(table.id, id)).get();
  const withoutTime = (id: string) => ({ ...stored(id), updatedAt: null });

  it('brings back the categories, with who chose them, and the suggestion', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    updateTransactions(db, [into], { categoryId: food }, 'rule');
    const before = [out, into].map(withoutTime);
    const undo = await link(into, out);
    expect(await suggested()).toEqual([]);
    const heard = await heardDuring(() => call('POST', 'transfers/undo', undo, 204));
    expect(heard).toEqual([[out, into].toSorted()]);
    expect([out, into].map(withoutTime)).toEqual(before);
    expect(pairs()).toEqual([]);
    expect(await suggested()).toEqual([[out, into]]);
    await call('POST', 'transfers/undo', undo, 409);
  });

  it('leaves a newer link of the same two alone', async () => {
    const [out, into] = [add(everyday, -500, { categoryId: food }), add(savings, 500)];
    const undo = await link(out, into);
    await call('POST', 'transfers/undo', undo, 204);
    const again = await link(out, into);
    const before = [await read(out), await read(into)];
    const { error } = await call<{ error: { code: string; message: string } }>(
      'POST',
      'transfers/undo',
      undo,
      409,
    );
    expect(error).toEqual({
      code: 'link_gone',
      message: 'That link is no longer there, so it cannot be undone',
    });
    expect([await read(out), await read(into)]).toEqual(before);
    await call('POST', 'transfers/undo', again, 204);
    expect(pairs()).toEqual([]);
  });

  it('refuses an undo that does not say which link it is about', async () => {
    const [out, into] = [add(everyday, -500, { categoryId: food }), add(savings, 500)];
    const { transferId: _, ...undo } = await link(out, into);
    const before = [await read(out), await read(into)];
    await call('POST', 'transfers/undo', undo, 400);
    expect([await read(out), await read(into)]).toEqual(before);
    expect(pairs()).toEqual([{ out, in: into }]);
  });

  it('brings back a refusal, and leaves a category alone that was changed since', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500, { categoryId: food })];
    await call('POST', 'transfers/rejections', { outLineId: out, inLineId: into }, 204);
    const undo = await link(out, into);
    await change(into, { categoryId: null });
    await call('POST', 'transfers/undo', undo, 204);
    expect((await read(into)).categoryId).toBeNull();
    expect(await suggested()).toEqual([]);
  });

  it('brings the categories back also after the amounts turned round', async () => {
    const [out, into] = [add(everyday, -50, { categoryId: food }), add(card, 50)];
    await change(into, { categoryId: food });
    const undo = await link(out, into);
    expect((await read(into)).categoryId).toBe(payment);
    // Into the other account, and so no card payment if it were linked now.
    await change(out, { amount: 50 });
    await call('POST', 'transfers/undo', undo, 204);
    for (const id of [out, into]) {
      expect(await read(id)).toMatchObject({ categoryId: food, excludeFromReports: false });
    }
  });

  it('leaves another category for transfers alone that was chosen since', async () => {
    const own = addCategory(db, 'Cottage fund', { kind: 'transfer', parentId: move }).id;
    const [out, into] = [add(everyday, -500, { categoryId: food }), add(card, 500)];
    const undo = await link(out, into);
    expect((await read(out)).categoryId).toBe(payment);
    await change(out, { categoryId: own });
    await change(into, { categoryId: move });
    await call('POST', 'transfers/undo', undo, 204);
    expect(await read(out)).toMatchObject({ categoryId: own, transfer: null, ...leftOut });
    expect(await read(into)).toMatchObject({ categoryId: move, transfer: null });
  });
});

it('tells which transactions are linked, as a whole or by a part', () => {
  const link = (outTransactionId: string, inTransactionId: string) =>
    db.insert(transfers).values({ outTransactionId, inTransactionId }).run();
  const [whole, side, alone] = [add(everyday, -100), add(savings, 100), add(everyday, -100)];
  link(whole, side);
  const day = { accountId: everyday, date: '2026-03-10' };
  const parts = [{ amount: -200 }, { amount: -300 }];
  const split = createTransaction(db, { ...day, amount: -500, parts }, 'manual').id;
  const part = db.select().from(table).where(eq(table.parentId, split)).get()?.id ?? '';
  link(part, add(savings, 200));
  // A link does not count while the other side is deleted.
  const [left, deleted] = [add(everyday, -700), add(savings, 700)];
  link(left, deleted);
  updateTransactions(db, [deleted], { deletedAt: '2026-03-30T00:00:00Z' }, 'manual');
  const ids = [whole, side, alone, split, left];
  expect([...readLinked(db, ids)].sort()).toEqual([whole, side, split].sort());
  expect(readLinked(db, [])).toEqual(new Set());
});

describe('linking for an import or a rule', () => {
  const codeOf = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
    return undefined;
  };

  it('keeps a category that was chosen by hand, and sets the others for whoever links', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500, { categoryId: food })];
    await change(out, { categoryId: food });
    updateTransactions(db, [into], { categoryId: food }, 'rule');
    expect(linkLines(db, [out, into], 'import').toSorted()).toEqual([out, into].toSorted());
    expect(await read(out)).toMatchObject({ categoryId: food, excludeFromReports: false });
    expect(await read(into)).toMatchObject({ categoryId: move, ...leftOut });
    const { categorySource, manualFields } =
      db.select().from(table).where(eq(table.id, into)).get() ?? {};
    expect({ categorySource, manualFields }).toEqual({
      categorySource: 'import',
      manualFields: [],
    });
  });

  it('never links a pair that was turned down, in either order', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    await call('POST', 'transfers/rejections', { outLineId: out, inLineId: into }, 204);
    expect(codeOf(() => linkLines(db, [out, into], 'import'))).toBe('rejected_pair');
    await change(out, { amount: 500 });
    await change(into, { amount: -500 });
    expect(codeOf(() => linkLines(db, [out, into], 'rule'))).toBe('rejected_pair');
    expect(await suggested()).toEqual([]);
    expect(pairs()).toEqual([]);
    // The owner still can.
    linkLines(db, [out, into], 'manual');
    expect(db.select().from(transferRejections).all()).toEqual([]);
  });

  it('is done when the two are linked already, but not when one is linked elsewhere', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    linkLines(db, [out, into], 'import');
    expect(linkLines(db, [into, out], 'import')).toEqual([]);
    expect(codeOf(() => linkLines(db, [out, add(savings, 500)], 'import'))).toBe('already_linked');
    expect(codeOf(() => linkLines(db, [out, into], 'manual'))).toBe('already_linked');
    expect(pairs()).toEqual([{ out, in: into }]);
  });

  it('has a code for each refusal, and an import goes on with the next pair', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    const [deleted, turnedDown] = [add(savings, 500), add(savings, 500)];
    await call('DELETE', `transactions/${deleted}`, undefined, 204);
    await call('POST', 'transfers/rejections', { outLineId: out, inLineId: turnedDown }, 204);
    const linked = add(card, 500);
    await link(linked, add(savings, -500));
    const cases = [
      ['missing_side', deleted],
      ['missing_side', newId()],
      ['rejected_pair', turnedDown],
      ['already_linked', linked],
      ['same_account', add(everyday, 500)],
      ['same_direction', add(savings, -500)],
      ['same_direction', add(dollars, 0)],
      ['other_amount', add(savings, 501)],
      ['split_side', add(savings, 500, { parts: [{ amount: 200 }, { amount: 300 }] })],
    ] as const;
    const codes = db.transaction((tx) => {
      const found = cases.map(([, id]) => codeOf(() => linkLines(tx, [out, id], 'import')));
      linkLines(tx, [out, into], 'import');
      return found;
    });
    expect(codes).toEqual(cases.map(([code]) => code));
    expect(pairs()).toContainEqual({ out, in: into });
  });
});

describe('rules on a side of a transfer', () => {
  let trip: string;
  beforeEach(() => {
    trip = addTag(db, 'Trip').id;
  });

  const text = 'MOVE 12';
  const addRule = (actions: object, more: object = {}) => {
    const payee = { field: 'original', match: 'contains', groups: [['move']] };
    return call('POST', 'rules', { name: '', conditions: { payee }, actions, ...more }, 201);
  };
  const runAll = async (overwriteManual: boolean) => {
    const { token } = await call<{ token: string }>('POST', 'rules/preview', { overwriteManual });
    return call('POST', 'rules/apply', { overwriteManual, token });
  };
  const stored = (id: string) => db.select().from(table).where(eq(table.id, id)).get();
  const links = () => db.select().from(transfers).all();

  it.each([
    ['one currency', false],
    ['one currency', true],
    ['two currencies', false],
    ['two currencies', true],
  ])(
    'change what the owner could, and never the link or an amount: %s, over what is set by hand: %s',
    async (currencies, overwriteManual) => {
      const there = currencies === 'one currency' ? { id: savings, amount: 5000 } : null;
      const pair = () => [
        add(everyday, -5000, { originalDescription: text }),
        add(there?.id ?? dollars, there?.amount ?? 3700),
      ];
      const [out = '', into = ''] = pair();
      await link(out, into);
      const [other, before] = [stored(into), links()];
      await addRule({
        ...{ categoryId: food, addTagIds: [trip], addNote: 'From a rule', reviewed: true },
        excludeFromReports: false,
      });
      await runAll(overwriteManual);

      expect(await read(out)).toMatchObject({
        ...{ amount: -5000, categoryId: move, notes: 'From a rule', reviewed: true },
        ...{ tagIds: [trip], excludeFromPlan: true, excludeFromReports: false },
        transfer: { transactionId: into, mirrorsAmount: !!there },
      });
      expect(stored(into)).toEqual(other);
      expect(links()).toEqual(before);

      // The owner's own change of the same fields ends in the same row.
      const [byHand = '', second = ''] = pair();
      await link(byHand, second);
      await change(byHand, {
        ...{ addTagIds: [trip], notes: 'From a rule', reviewed: true, excludeFromReports: false },
      });
      const { excludeFromPlan, excludeFromReports, derivedExclusions } = stored(byHand) ?? {};
      expect(stored(out)).toMatchObject({ excludeFromPlan, excludeFromReports, derivedExclusions });
    },
  );

  it('keep the link and the amounts when code gives a side another category as a rule', async () => {
    const [out, into] = [add(everyday, -5000), add(savings, 5000)];
    linkLines(db, [out, into], 'import');
    const before = links();
    for (const write of [
      () => updateTransactions(db, [out], { categoryId: food }, 'rule'),
      () => updateEach(db, [{ id: out, changes: { categoryId: food } }], 'rule'),
    ]) {
      updateTransactions(db, [out], { categoryId: move }, 'rule');
      write();
      expect(stored(out)).toMatchObject({
        ...{ amount: -5000, categoryId: food, categorySource: 'rule' },
        ...{ excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] },
      });
      expect(stored(into)).toMatchObject({ amount: 5000, categoryId: move, ...leftOut });
      expect(links()).toEqual(before);
    }
    updateTransactions(db, [out], { categoryId: null }, 'rule');
    expect(stored(out)).toMatchObject({ categoryId: null, categorySource: null });
  });

  describe('on their way in', () => {
    const incoming = async () => {
      const draft: DraftTransaction = {
        ...{ accountId: everyday, date: '2026-03-10', amount: -5000, status: 'cleared' },
        ...{ originalDescription: text, payeeName: null, tagIds: [] },
      };
      await emit('import.normalise', { db, drafts: [draft] });
      return draft;
    };
    const save = ({ payeeName: _, ruleIds: __, ruleExclusions: ___, ...row }: DraftTransaction) =>
      createTransaction(db, row as Parameters<typeof createTransaction>[1], 'import').id;
    const announce = (transactionIds: string[], ruleIds?: string[]) =>
      emit('transactions.changed', { db, transactionIds, source: 'import', ruleIds });

    it('decide first, then the import links, and neither undoes the other', async () => {
      await addRule({ categoryId: food, addTagIds: [trip], excludeFromPlan: true });
      const [draft, into] = [await incoming(), add(savings, 5000)];
      expect(draft).toMatchObject({ categoryId: food, categorySource: 'rule' });
      const out = save(draft);
      expect(linkLines(db, [out, into], 'import')).toEqual([out, into]);
      const linked = {
        ...{ amount: -5000, categoryId: move, tagIds: [trip] },
        ...{ ...leftOut, transfer: { transactionId: into } },
      };
      expect(await read(out)).toMatchObject(linked);
      expect(stored(out)).toMatchObject({ categorySource: 'import' });
      const before = [stored(out), stored(into), links()];
      await announce([out, into], draft.ruleIds);
      for (const overwriteManual of [false, true]) await runAll(overwriteManual);
      expect([stored(out), stored(into), links()]).toEqual(before);
      expect(await read(out)).toMatchObject(linked);
      // The rule still has its own exclusion when the transfer category goes.
      expect(stored(out)?.derivedExclusions).toEqual(['excludeFromReports']);
    });

    it('get back the exclusion that a rule names as off, right after the link', async () => {
      await addRule({ categoryId: food, excludeFromReports: false });
      const [draft, into] = [await incoming(), add(savings, 5000)];
      const out = save(draft);
      const ids = linkLines(db, [out, into], 'import');
      expect(stored(out)).toMatchObject(leftOut);
      const { ruleExclusions: exclusions } = draft;
      updateEach(db, [{ id: out, changes: {}, exclusions }], 'rule');
      expect(stored(out)).toMatchObject({
        ...{ categoryId: move, excludeFromPlan: true, excludeFromReports: false },
      });
      const before = [stored(out), stored(into), links()];
      const heard = await heardDuring(() => announce(ids, draft.ruleIds));
      expect(heard).toEqual([[out, into].toSorted()]);
      await runAll(false);
      expect([stored(out), stored(into), links()], 'nothing waits for a run').toEqual(before);
    });

    it('leave a side that is linked by the time the bank posts it', async () => {
      const [out, into] = [add(everyday, -5000, { status: 'pending' }), add(savings, 5000)];
      linkLines(db, [out, into], 'import');
      await addRule({ categoryId: food, addTagIds: [trip] });
      const [draft, before] = [await incoming(), links()];
      const ruleIds = fillFromDraft(db, out, draft);
      expect(ruleIds).toEqual(draft.ruleIds);
      await announce([out], ruleIds);
      expect(await read(out)).toMatchObject({
        ...{ amount: -5000, categoryId: move, tagIds: [trip] },
        ...leftOut,
      });
      expect(links()).toEqual(before);
    });
  });

  it('for entries by hand run on what was entered, not on the side that was there', async () => {
    const isManual = { applyToManual: true, conditions: { accountIds: [everyday, savings] } };
    await addRule({ categoryId: food, addTagIds: [trip] }, isManual);
    const entry = { date: '2026-03-10', accountId: everyday, amount: -5000 };
    const enter = (more: object) => call('POST', 'transactions', { ...entry, ...more }, 201);
    const sideOfRule = { categoryId: move, ...leftOut, tagIds: [trip] };

    const both = await enter({ transfer: { accountId: savings } });
    expect(both).toMatchObject({ ...sideOfRule, amount: -5000 });
    expect(await otherSideOf(both)).toMatchObject({ ...sideOfRule, amount: 5000 });

    const there = add(savings, 5000);
    const part = add(savings, 9000, { parts: [{ amount: 8000 }, { amount: 1000 }] });
    const partId = (await read(part)).parts[1]?.id;
    let made: Transaction[] = [];
    const heard = await heardDuring(async () => {
      made = [
        await enter({ transfer: { lineId: there } }),
        await enter({ amount: -1000, transfer: { lineId: partId } }),
      ];
    });
    for (const entered of made) expect(entered).toMatchObject(sideOfRule);
    expect(await read(there)).toMatchObject({ categoryId: move, ...leftOut, tagIds: [] });
    // One event for each entry, with both sides.
    const idsOf = (index: number, other: string) => [made[index]?.id ?? '', other].toSorted();
    expect(heard).toEqual([idsOf(0, there), idsOf(1, part)]);
  });

  it('is told once about a side that also turns out to pay a bill', async () => {
    const date = today();
    const pay = {
      ...{ kind: 'income', payeeName: 'Quay Office', amount: 5000, accountId: savings },
      ...{ schedule: { every: 'day', interval: 60 }, startDate: date },
    };
    await call('POST', 'recurring', pay, 201);
    const payeeId = db.select().from(payees).where(eq(payees.name, 'Quay Office')).get()?.id;
    // Nobody was told about it, so it is matched when the next thing happens.
    const there = add(savings, 5000, { date, payeeId });
    let entered: Transaction | undefined;
    const heard = await heardDuring(async () => {
      const entry = { date, accountId: everyday, amount: -5000, transfer: { lineId: there } };
      entered = await call('POST', 'transactions', entry, 201);
    });
    expect(stored(there)?.recurringOccurrenceId).toBeTruthy();
    expect(heard).toEqual([[entered?.id, there].toSorted()]);
  });
});

describe('unlinking', () => {
  it('leaves both sides as transfers that are not suggested again', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    await link(out, into);
    const { transfer } = await read(out);
    const heard = await heardDuring(() =>
      call('DELETE', `transfers/${transfer?.id}`, undefined, 204),
    );
    expect(heard).toEqual([[out, into].toSorted()]);
    for (const id of [out, into]) {
      expect(await read(id)).toMatchObject({ transfer: null, categoryId: move, ...leftOut });
    }
    await call('DELETE', `transfers/${transfer?.id}`, undefined, 404);
    expect(await suggested()).toEqual([]);
    // Now each goes its own way.
    await change(out, { amount: -900, date: '2026-04-01', accountId: card });
    expect(await read(into)).toMatchObject({ amount: 500, date: '2026-03-10' });
    // Linking them by hand takes that back.
    await change(out, { amount: -500, accountId: everyday });
    await link(out, into);
    expect(db.select().from(transferRejections).all()).toEqual([]);
  });
});

describe('changing one side', () => {
  let out: string;
  let into: string;
  beforeEach(async () => {
    out = add(everyday, -500);
    into = add(savings, 500, { date: '2026-03-11', status: 'pending' });
    await link(out, into);
  });

  it('changes the amount and the date of the other in the same step', async () => {
    const heard = await heardDuring(() => change(into, { amount: 650, date: '2026-03-20' }));
    expect(await read(out)).toMatchObject({ amount: -650, date: '2026-03-20', status: 'cleared' });
    expect(await read(into)).toMatchObject({ status: 'pending' });
    expect(heard).toEqual([[out, into].toSorted()]);
  });

  it('leaves everything else of the other side alone', async () => {
    await change(out, { notes: 'For the trip', payeeName: 'Robin', reviewed: true, flag: 'red' });
    expect(await read(into)).toMatchObject({ notes: null, payeeId: null, date: '2026-03-11' });
  });

  it('turns the transfer round when the amount changes direction', async () => {
    await change(out, { amount: 500 });
    expect(await read(into)).toMatchObject({ amount: -500, transfer: { transactionId: out } });
    expect(pairs()).toEqual([{ out: into, in: out }]);
  });

  it('refuses what would break it, and changes neither side', async () => {
    const before = [await read(out), await read(into)];
    expect(await refused(out, { accountId: card })).toBe('linked_transfer');
    expect(await refused(out, { amount: 0 })).toBe('linked_transfer');
    expect(await refused(out, { transfer: { accountId: card } })).toBe('linked_transfer');
    const parts = [{ amount: -100 }, { amount: -400 }];
    expect(await refused(out, { parts })).toBe('linked_transfer');
    expect(await refused(out, { amount: -600, tagIds: [newId()] })).toBe('unprocessable_entity');
    expect([await read(out), await read(into)]).toEqual(before);
  });

  it('follows into a closed account', async () => {
    await call('PATCH', `accounts/${savings}`, { closed: true });
    await change(out, { amount: -650 });
    expect((await read(into)).amount).toBe(650);
  });

  it('leaves a deleted side alone, which comes back without the link', async () => {
    await call('DELETE', `transactions/${into}`, undefined, 204);
    await change(out, { amount: -650, date: '2026-04-01' });
    const back = await call('POST', `transactions/${into}/restore`);
    expect(back).toMatchObject({ amount: 500, date: '2026-03-11', unlinked: true });
  });

  it('takes both sides along when both are deleted, and back', async () => {
    const target = { kind: 'rows', ids: [out, into] };
    await call('POST', 'transactions/bulk/delete', { target });
    expect(pairs()).toHaveLength(1);
    await call('POST', 'transactions/bulk/restore', { ids: [out, into] });
    expect((await read(out)).transfer?.transactionId).toBe(into);
  });

  it('keeps the amounts of two currencies apart, and only shares the day', async () => {
    const [cad, usd] = [add(everyday, -1000), add(dollars, 730)];
    await link(cad, usd);
    await change(cad, { amount: -1100, date: '2026-03-25' });
    expect(await read(usd)).toMatchObject({ amount: 730, date: '2026-03-25' });
    expect(await refused(cad, { amount: 1100 })).toBe('linked_transfer');
  });

  it('never overwrites an amount that was not the opposite, whatever the currencies are', async () => {
    const [cad, usd] = [add(everyday, -1000), add(dollars, 730)];
    await link(cad, usd);
    await setCurrency(dollars, 'CAD');
    expect(pairs()).toHaveLength(2);
    expect((await read(cad)).transfer).toMatchObject({ mirrorsAmount: false });
    await change(cad, { amount: -1100, date: '2026-03-25' });
    expect(await read(usd)).toMatchObject({ amount: 730, date: '2026-03-25' });
    expect(await refused(cad, { amount: 1100 })).toBe('linked_transfer');
    // Once they are opposites again, one follows the other.
    await change(cad, { amount: -730 });
    expect((await read(usd)).transfer).toMatchObject({ mirrorsAmount: true });
    await change(usd, { amount: 800 });
    expect((await read(cad)).amount).toBe(-800);
  });

  it('stops following when an account gets another currency', async () => {
    await setCurrency(savings, 'USD');
    expect(pairs()).toEqual([{ out, in: into }]);
    await change(out, { amount: -650 });
    expect((await read(into)).amount).toBe(500);
  });
});

describe('a part of a split as a side', () => {
  let split: Transaction;
  let kept: string;
  let moved: string;
  let into: string;
  beforeEach(async () => {
    split = await read(
      add(everyday, 3000, { parts: [{ amount: 3400, categoryId: food }, { amount: -400 }] }),
    );
    [kept, moved] = split.parts.map(({ id }) => id) as [string, string];
    into = add(savings, 400);
    await link(moved, into);
  });

  it('has its amount mirrored when the split changes', async () => {
    const parts = [
      { id: kept, amount: 3500 },
      { id: moved, amount: -500 },
    ];
    await change(split.id, { parts });
    expect((await read(into)).amount).toBe(500);
  });

  it('is changed in its split and not from the other side', async () => {
    expect(await refused(into, { amount: 450 })).toBe('linked_transfer');
    const gone = [{ id: kept, amount: 3400 }, { amount: -400 }];
    expect(await refused(split.id, { parts: gone })).toBe('linked_transfer');
    expect(await refused(split.id, { parts: [] })).toBe('linked_transfer');
    expect((await read(split.id)).parts.map(({ amount }) => amount)).toEqual([3400, -400]);
  });

  it('lets the other side change its amount when that is in another currency', async () => {
    const usd = add(dollars, -2500);
    await link(kept, usd);
    expect((await read(usd)).transfer).toMatchObject({ partId: kept, mirrorsAmount: false });
    await change(usd, { amount: -2600 });
    expect((await read(split.id)).parts.map(({ amount }) => amount)).toEqual([3400, -400]);
  });

  it('takes its split and all that is linked to that to another day', async () => {
    const paid = add(card, -3400);
    await link(kept, paid);
    await change(into, { date: '2026-04-04' });
    for (const id of [split.id, paid, into]) expect((await read(id)).date).toBe('2026-04-04');
    const dates = db.select().from(table).where(eq(table.parentId, split.id)).all();
    expect(dates.map(({ date }) => date)).toEqual(['2026-04-04', '2026-04-04']);
  });
});

const suggestions = () => call<TransferSuggestions>('GET', 'transfers/suggestions');
const suggested = async () =>
  (await suggestions()).items.map(({ out, in: into }) => [out.id, into.id]);

describe('suggestions', () => {
  it('offers opposite amounts in two accounts within five days', async () => {
    const at = (accountId: string, amount: number, day: number, more = {}) =>
      add(accountId, amount, { date: `2026-03-${String(day).padStart(2, '0')}`, ...more });
    const robin = addPayee(db, 'Robin').id;
    const wanted = [
      [at(everyday, -100, 10, { payeeId: robin }), at(savings, 100, 15)],
      [at(everyday, -200, 9, { categoryId: move }), at(card, 200, 4, { categoryId: food })],
    ];
    at(everyday, -300, 10);
    at(savings, 300, 16);
    at(everyday, -400, 10);
    at(everyday, 400, 10);
    at(everyday, -500, 10);
    at(dollars, 500, 10);
    at(everyday, -600, 10);
    at(savings, 600, 10, { deletedAt: '2026-03-11T00:00:00.000Z' });
    await link(at(everyday, -700, 10), at(savings, 700, 10));
    // What the owner called groceries is not a transfer.
    at(everyday, -800, 10);
    await change(at(savings, 800, 10), { categoryId: food });
    // Neither is a split as a whole, but a part of it can be.
    at(everyday, -900, 10);
    const split = await read(at(savings, 900, 10, { parts: [{ amount: 850 }, { amount: 50 }] }));
    wanted.push([at(card, -50, 10), split.parts[1]?.id as string]);

    const answer = await suggestions();
    expect(answer.count).toBe(3);
    const found = answer.items.map(({ out, in: into }) => [out.id, into.id]);
    expect(found.toSorted()).toEqual(wanted.toSorted());
    expect(answer.items[0]).toEqual({
      out: {
        id: wanted[0]?.[0],
        transactionId: wanted[0]?.[0],
        accountId: everyday,
        date: '2026-03-10',
        amount: -100,
        name: 'Robin',
        categoryId: null,
      },
      in: expect.objectContaining({ id: wanted[0]?.[1], name: null }),
    });
  });

  it('puts each line in one pair at most, with the nearest day', async () => {
    const near = add(everyday, -100, { date: '2026-03-12' });
    const far = add(everyday, -100, { date: '2026-03-10' });
    const into = add(savings, 100, { date: '2026-03-13' });
    expect(await suggested()).toEqual([[near, into]]);
    await call('POST', 'transfers/rejections', { outLineId: near, inLineId: into }, 204);
    expect(await suggested()).toEqual([[far, into]]);
    await link(far, into);
    expect(await suggested()).toEqual([]);
  });

  it('takes the older line of two on days that are equally near', async () => {
    const [early, late] = ['2026-03-08', '2026-03-12'];
    const first = add(everyday, -100, { date: '2026-03-10' });
    const older = add(card, 100, { date: early });
    add(savings, 100, { date: late });
    expect(await suggested()).toContainEqual([first, older]);
    // Also when the later day, or the one paid out, was entered first.
    const into = add(savings, 200, { date: '2026-03-10' });
    const oldest = add(everyday, -200, { date: late });
    add(card, -200, { date: early });
    expect(await suggested()).toContainEqual([oldest, into]);
    expect((await suggestions()).count).toBe(2);
  });

  it('remembers what was turned down, until that is taken back', async () => {
    const pair = { outLineId: add(everyday, -100), inLineId: add(savings, 100) };
    await call('POST', 'transfers/rejections', pair, 204);
    await call('POST', 'transfers/rejections', pair, 204);
    expect(await suggestions()).toEqual({ count: 0, items: [] });
    await call('POST', 'transfers/rejections/undo', pair, 204);
    expect((await suggestions()).count).toBe(1);
    await call('POST', 'transfers/rejections', { ...pair, inLineId: newId() }, 404);
  });

  it('offers a side again when its other side is deleted', async () => {
    const [out, first, second] = [add(everyday, -100), add(savings, 100), add(card, 100)];
    await link(out, first);
    expect(await suggested()).toEqual([]);
    await call('DELETE', `transactions/${first}`, undefined, 204);
    expect(await suggested()).toEqual([[out, second]]);
  });
});

describe('candidates for the other side', () => {
  const find = (query: Record<string, string | number>) => {
    const all = { ownAccountId: everyday, accountId: savings, date: '2026-03-10', ...query };
    const params = new URLSearchParams(
      Object.entries(all).map(([key, value]) => [key, `${value}`]),
    );
    return call<TransferCandidate[]>('GET', `transfers/candidates?${params}`);
  };
  const idsOf = (sides: TransferCandidate[]) => sides.map(({ id }) => id);

  it('finds the same amount in a month around, the nearest first', async () => {
    const [late, near] = [
      add(savings, 100, { date: '2026-03-31' }),
      add(savings, 100, { date: '2026-03-08' }),
    ];
    add(savings, 100, { date: '2026-04-10' });
    add(savings, 101);
    add(savings, -100);
    add(card, 100);
    await link(add(savings, 100), add(card, -100));
    expect(idsOf(await find({ amount: -100 }))).toEqual([near, late]);
    expect(await find({ amount: 0 })).toEqual([]);
    expect(await find({ amount: -100, accountId: everyday })).toEqual([]);
  });

  it('gives the nearest five at most', async () => {
    const ids = [5, 4, 3, 2, 1, 0].map((days) =>
      add(savings, 100, { date: addDays('2026-03-10', days) }),
    );
    expect(idsOf(await find({ amount: -100 }))).toEqual(ids.toReversed().slice(0, 5));
  });

  it('says which ones were unlinked from this line or turned down', async () => {
    const own = add(everyday, -100);
    const [unlinked, other] = [add(savings, 100), add(savings, 100, { date: '2026-03-11' })];
    await link(own, unlinked);
    await call('DELETE', `transfers/${(await read(own)).transfer?.id}`, undefined, 204);
    const said = async (query: object) =>
      (await find({ amount: -100, ...query })).map(({ id, isRejected }) => [id, isRejected]);
    expect(await said({ lineId: own })).toEqual([
      [unlinked, true],
      [other, false],
    ]);
    expect(await said({})).toEqual([
      [unlinked, false],
      [other, false],
    ]);
  });

  it('finds a plausible amount in another currency', async () => {
    const [less, more] = [add(dollars, 730), add(dollars, 1990, { date: '2026-03-15' })];
    for (const amount of [499, 2001, -730]) add(dollars, amount);
    add(dollars, 730, { date: '2026-03-16' });
    expect(idsOf(await find({ amount: -1000, accountId: dollars }))).toEqual([less, more]);
  });
});

interface Line {
  id: string;
  amount: number;
  gone: number;
  currency: string;
  link: string | null;
  other: string | null;
}

it('never leaves half a pair, whatever is changed, linked, unlinked and deleted', async () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const pick = <T>(list: T[]) => list[random(list.length)] as T;
  const accountIds = [everyday, savings, card, dollars];
  /** Every line, with what it is linked to and whether that follows its amount. */
  const readLines = () => {
    const lines = db.all<Line>(sql`
      select t.id, t.amount, t.deleted_at is not null as gone, a.currency, x.id as link,
        case t.id when x.out_transaction_id then x.in_transaction_id else x.out_transaction_id end as other
      from transactions t join accounts a on a.id = t.account_id
      left join transfers x on t.id in (x.out_transaction_id, x.in_transaction_id)`);
    return new Map(lines.map((line) => [line.id, line]));
  };
  const isLive = (line?: Line) => !!line && !line.gone;
  let [mostLinked, mirrored, independent] = [0, 0, 0];
  /** Only an exact opposite in one currency follows. Nothing else ever changes an amount. */
  const checkAmounts = (id: string, before: Map<string, Line>, round: number) => {
    const after = readLines();
    const [own, now] = [before.get(id) as Line, after.get(id) as Line];
    const other = isLive(own) ? before.get(own.other ?? '') : undefined;
    const isChanged = own.amount !== now.amount;
    const follows =
      isChanged &&
      isLive(other) &&
      other?.currency === own.currency &&
      other.amount === -own.amount;
    if (follows) mirrored += 1;
    else if (isChanged && isLive(other)) independent += 1;
    for (const line of after.values()) {
      if (line.id === id) continue;
      const isFollower = follows && line.id === own.other;
      const expected = isFollower ? -now.amount : before.get(line.id)?.amount;
      expect(line.amount, `round ${round}`).toBe(expected);
    }
  };
  const ids = Array.from({ length: 24 }, (_, index) =>
    add(accountIds[index % 4] as string, (index % 8 < 4 ? -1 : 1) * 100 * (1 + (index % 3))),
  );
  for (let round = 0; round < 600; round += 1) {
    // Half of the time one that is linked, as there would be few otherwise.
    const linked = pairs().flatMap(({ out, in: into }) => [out, into]);
    const id = pick(linked.length > 0 && random(2) === 0 ? linked : ids);
    const row = await app.request(`/api/transactions/${id}`);
    const isThere = row.status === 200;
    const { transfer } = isThere ? ((await row.json()) as Transaction) : { transfer: null };
    const send = (method: string, path: string, json?: object) =>
      app.request(`/api/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: json && JSON.stringify(json),
      });
    const actions = [
      () => send('PATCH', `transactions/${id}`, { amount: (random(9) - 4) * 100 }),
      () => send('PATCH', `transactions/${id}`, { amount: (random(9) - 4) * 100 }),
      () => send('PATCH', `transactions/${id}`, { date: addDays('2026-03-10', random(9)) }),
      () => send('PATCH', `transactions/${id}`, { accountId: pick(accountIds) }),
      () => send('POST', 'transfers', { lineIds: [id, pick(ids)] }),
      () => send('POST', 'transfers', { lineIds: [id, opposite()] }),
      () => send('POST', 'transfers', { lineIds: [id, opposite()] }),
      () => send('POST', 'transfers', { lineIds: [id, opposite()] }),
      () => changeCurrency(),
      () => (transfer ? send('DELETE', `transfers/${transfer.id}`) : undefined),
      () => send(isThere ? 'DELETE' : 'POST', `transactions/${id}${isThere ? '' : '/restore'}`),
    ];
    const before = readLines();
    const opposite = () => {
      const isOpposite = ({ amount }: Line) => amount === -(before.get(id)?.amount ?? 0);
      return pick([...before.values()].filter(isOpposite))?.id ?? pick(ids);
    };
    const changeCurrency = async () => {
      const links = db.select().from(transfers).all();
      const currency = pick(['CAD', 'CAD', 'USD']);
      const json = { currency, currencyConfirmed: true };
      const answer = await send('PATCH', `accounts/${pick(accountIds)}`, json);
      expect(answer.status).toBe(200);
      expect(db.select().from(transfers).all()).toEqual(links);
      return answer;
    };
    const answer = await pick(actions)();
    expect(answer?.status ?? 200).toBeLessThan(500);
    checkAmounts(id, before, round);

    const broken = db.all(sql`
      select o.id, i.id from transfers x
      join transactions o on o.id = x.out_transaction_id
      join transactions i on i.id = x.in_transaction_id
      where o.deleted_at is null and i.deleted_at is null and (
        o.account_id = i.account_id or o.amount >= 0 or i.amount <= 0)`);
    expect(broken, `round ${round}`).toEqual([]);
    mostLinked = Math.max(mostLinked, pairs().length);
  }
  expect(mostLinked).toBeGreaterThan(2);
  expect(mirrored).toBeGreaterThan(5);
  expect(independent).toBeGreaterThan(5);
});
