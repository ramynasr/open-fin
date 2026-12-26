import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { addDefaultCategories } from '../../../db/default-categories.ts';
import { categories, transactions } from '../../../db/schema/index.ts';
import { matchText } from '../../../shared/names.ts';
import {
  type RuleTemplate,
  type TemplateKey,
  templateKeys,
} from '../../../shared/rule-templates.ts';
import { mostRules, type RuleItem, ruleCreate } from '../../../shared/rules.ts';
import type { DraftTransaction } from '../../lib/hooks.ts';
import { addAccount, addTransaction, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { mergeCategory } from '../categories/service.ts';
import { runOnDrafts } from './run.ts';
import { createRule } from './service.ts';
import { templates } from './templates.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let accountId = '';

beforeEach(() => {
  db = createTestDb();
  addDefaultCategories(db);
  call = requester(testApp({ db }).app, '/api/rules');
  accountId = addAccount(db).id;
});

const list = async (): Promise<RuleTemplate[]> => (await call('GET', '/templates')).body;
const find = async (key: TemplateKey) => {
  const found = (await list()).find((template) => template.key === key);
  if (!found) throw new Error(`No template ${key}`);
  return found;
};
const add = async (...keys: TemplateKey[]): Promise<RuleItem[]> => {
  const { status, body } = await call('POST', '/templates', { keys });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};
const rulesNow = async (): Promise<RuleItem[]> => (await call('GET', '')).body;
const idOf = (name: string) => {
  const found = db.select().from(categories).where(eq(categories.name, name)).all();
  expect(found, name).toHaveLength(1);
  return found[0]?.id ?? '';
};
const nameOf = (id: string | null | undefined) =>
  db
    .select()
    .from(categories)
    .all()
    .find((category) => category.id === id)?.name ?? null;

/** What an import makes of a bank text with the rules there are. */
async function importing(originalDescription: string, amount: number) {
  const draft: DraftTransaction = {
    ...{ accountId, date: '2026-03-10', amount, originalDescription, payeeName: 'As it was' },
    ...{ tagIds: [], status: 'cleared' },
  } as DraftTransaction;
  await runOnDrafts(db, [draft]);
  const { payeeName, notes = null, categoryId } = draft;
  return { payeeName, notes, category: nameOf(categoryId) };
}
const untouched = { payeeName: 'As it was', notes: null, category: null };

/**
 * For each template what its rule does with its own example, further texts that it finds, and at least
 * one that is near enough to be mistaken. Money in is positive. The names in them are made up.
 */
const cases: Record<
  TemplateKey,
  {
    does: Partial<Record<keyof typeof untouched, string>>;
    /** With the payee, where the text gives another one than the example. */
    also: (string | [text: string, payeeName: string])[];
    not: [string, number][];
  }
> = {
  etransfer_sent: {
    does: { payeeName: 'Robin Puffin', notes: 'e-Transfer sent' },
    also: [
      ['Interac e-Transfer to: ROBIN P', 'Robin P'],
      ['VIREMENT INTERAC À ÉLOÏSE L’HERON', 'Éloïse L’Heron'],
      // Without a name, or with one that is only a code, the payee stays.
      ['SEND E-TFR ***x0x', 'As it was'],
      ['E-TRANSFER SENT', 'As it was'],
      ['E-TRANSFER SENT K7P2QX', 'As it was'],
    ],
    not: [
      ['HERON TRANSFER STATION CAFE', -900],
      ['INTERAC E-TRANSFER FEE', -100],
      ['E-TRANSFER SENT ROBIN PUFFIN K7P2QX', 900],
    ],
  },
  etransfer_received: {
    does: { payeeName: 'Wren Teal', notes: 'e-Transfer received' },
    also: [
      ['INTERAC E-TRANSFER FROM: WREN T', 'Wren T'],
      ['Virement Interac reçu WREN', 'Wren'],
    ],
    not: [
      ['TEAL TRANSFER COACHES REFUND', 900],
      ['E-TRANSFER CANCELLED WREN TEAL', 900],
    ],
  },
  preauthorised_debit: {
    does: { payeeName: 'Mossy Pine Ins', notes: 'Pre-authorised debit' },
    also: ['Misc Payment MOSSY PINE INS', ['PRÉLÈVEMENT AUTOMATIQUE MOSSY PINE', 'Mossy Pine']],
    not: [
      ['MISCHIEF AND CO', -900],
      ['PRE-AUTHORIZED PAYMENT MOSSY PINE', 900],
    ],
  },
  bill_payment: {
    does: { payeeName: 'Copper Kite Hydro', notes: 'Bill payment' },
    also: [
      ['Online Banking payment - 0000 MOSSY PINE', 'Mossy Pine'],
      ['PAIEMENT DE FACTURE / MOSSY PINE', 'Mossy Pine'],
    ],
    not: [
      ["BILL'S PAYMENT KIOSK", -900],
      ['ONLINE BANKING TRANSFER - 0000', -900],
    ],
  },
  cash_withdrawal: {
    does: { payeeName: 'Cash' },
    also: ['ABM WITHDRAWAL 0231', 'RETRAIT AU GUICHET'],
    not: [
      ['ATMOSPHERE LAMPS', -900],
      ['CASH AND CARROT GROCER', -900],
    ],
  },
  bank_fee: {
    does: { payeeName: 'Bank fee', category: 'Account fees' },
    also: ['INTERAC e-Transfer fee', 'FRAIS MENSUELS', 'SERVICE CHARGE 0231'],
    not: [
      ['HERON SERVICE CHARGE POINT', -900],
      ['MONTHLY FEE REBATE', 900],
    ],
  },
  conversion_fee: {
    does: { payeeName: 'Currency conversion fee', category: 'Account fees' },
    also: ['FX FEE', 'FRAIS DE CONVERSION'],
    not: [['FOREIGN EXCHANGE BOOKSHOP', -900]],
  },
  interest_charged: {
    does: { payeeName: 'Interest charged', category: 'Card interest' },
    also: ['INTEREST CHARGES - CASH', "FRAIS D'INTÉRÊT"],
    not: [
      ['PINTEREST ADS', -900],
      ['INTEREST CHARGE REVERSED', 900],
    ],
  },
  interest_earned: {
    does: { payeeName: 'Interest earned', category: 'Savings interest' },
    also: ['Interest paid', 'INTÉRÊT SUR ÉPARGNE'],
    not: [
      ['POINT OF INTEREST TOURS REFUND', 900],
      ['INTEREST PAID ON LOAN', -900],
    ],
  },
  pay: {
    does: { payeeName: 'Maple Kettle Ltd', notes: 'Payroll deposit', category: 'Pay' },
    also: [
      'PAYROLL MAPLE KETTLE LTD',
      'PAIE / MAPLE KETTLE LTD',
      ['DÉPÔT DE PAIE MAPLE KETTLE', 'Maple Kettle'],
    ],
    not: [
      ['PAYROLL SOFTWARE SHOP', -900],
      ['PAIEMENT FACTICE BOUTIQUE', 900],
    ],
  },
  mortgage: {
    does: { payeeName: 'Boreal Heron', notes: 'Mortgage payment', category: 'Mortgage' },
    also: ['PRÊT HYPOTHÉCAIRE BOREAL HERON'],
    not: [
      ['HERON MORTGAGE ADVICE', -900],
      ['MORTGAGE REFUND', 900],
    ],
  },
  card_payment: {
    does: { payeeName: 'Card payment', category: 'Card payment' },
    also: ['PAYMENT RECEIVED - THANK YOU', 'PAIEMENT - MERCI'],
    not: [
      ['THANK YOU BAKERY PAYMENT', 900],
      ['PAYMENT THANK YOU CARDS SHOP', -900],
    ],
  },
};

describe.each(templateKeys)('the template %s', (key) => {
  const { direction, example } = templates[key];
  const amount = direction === 'in' ? 900 : -900;
  const { does, also, not } = cases[key];
  const doesIt = async () => {
    for (const one of [example, ...also]) {
      const [text, payeeName] = typeof one === 'string' ? [one] : one;
      const expected = { ...untouched, ...does, ...(payeeName && { payeeName }) };
      expect(await importing(text, amount), text).toEqual(expected);
    }
  };

  it('does what it says with its example, and leaves others alone', async () => {
    await add(key);
    await doesIt();
    for (const [text, size] of not) {
      expect(await importing(text, size), text).toEqual(untouched);
    }
  });

  it('is the only one for its texts', async () => {
    await add(...templateKeys);
    await doesIt();
  });
});

it('shares no text between two templates, which is how a rule is known', () => {
  const texts = Object.values(templates).flatMap(({ starts }) => starts.map(matchText));
  expect(new Set(texts).size).toBe(texts.length);
});

it('adds no rule by itself', async () => {
  expect((await list()).map(({ key, ruleId }) => [key, ruleId])).toEqual(
    templateKeys.map((key) => [key, null]),
  );
  expect(await rulesNow()).toEqual([]);
});

describe('what it would match', () => {
  it('is what a preview of the rule says, also below a rule that stops', async () => {
    const addRow = (originalDescription: string, amount: number) =>
      addTransaction(db, { accountId, amount, originalDescription });
    for (const text of ['MONTHLY FEE', 'Monthly fee 2', 'SERVICE CHARGE']) addRow(text, -500);
    addRow('MONTHLY FEE', 500);
    addRow('PAYROLL DEPOSIT MAPLE KETTLE', 90_000);
    // Entered by hand, which rules pass over.
    addTransaction(db, { accountId, amount: -500, notes: 'MONTHLY FEE' }, 'manual');
    const check = async (fees: number) => {
      const all = await list();
      for (const { name, conditions, actions, matched } of all) {
        const draft = { name, conditions, actions };
        expect(matched, name).toBe((await call('POST', '/preview', { draft })).body.matched);
      }
      const counts = Object.fromEntries(all.map(({ key, matched }) => [key, matched]));
      expect(counts).toMatchObject({ bank_fee: fees, pay: 1, mortgage: 0 });
    };
    await check(3);
    const conditions = {
      payee: { field: 'original', match: 'contains', groups: [['service']] },
    };
    await call('POST', '', { conditions, actions: {}, stopProcessing: true });
    await check(2);
  });

  it('changes nothing that is there when the rule is added', async () => {
    const { id } = addTransaction(db, {
      ...{ accountId, amount: -500, originalDescription: 'MONTHLY FEE' },
    });
    const read = () => db.select().from(transactions).where(eq(transactions.id, id)).get();
    const before = read();
    await add('bank_fee');
    expect(read()).toEqual(before);
  });
});

it('names the payees it would take, as a run would then give them', async () => {
  const texts = ['STUDIO 54', 'ROBIN PUFFIN K7P2QX', 'ROBIN PUFFIN R3T9MB', 'K7P2QX'];
  for (const text of texts) {
    addTransaction(db, { accountId, amount: -500, originalDescription: `E-TRANSFER SENT ${text}` });
  }
  const { matched, payees } = await find('etransfer_sent');
  expect(matched).toBe(4);
  expect(payees.toSorted()).toEqual(['Robin Puffin', 'Studio']);
  expect((await find('bank_fee')).payees).toEqual([]);
  const [rule] = await add('etransfer_sent');
  const { body } = await call('POST', '/preview', { ruleId: rule?.id });
  const given = body.samples.flatMap(
    ({ changes }: { changes: { payeeName?: string } }) => changes.payeeName ?? [],
  );
  expect([...new Set(given)].sort()).toEqual(['Robin Puffin', 'Studio']);
});

it('leaves a rule that was added before the payee came from the text', async () => {
  const [{ name, conditions } = {}] = (await list()).filter(({ key }) => key === 'etransfer_sent');
  const before = { name, conditions, actions: { addNote: 'e-Transfer sent' } };
  const { body: rule } = await call('POST', '', before);
  expect((await find('etransfer_sent')).ruleId).toBe(rule.id);
  expect(await add('etransfer_sent')).toEqual([]);
  expect(await rulesNow()).toEqual([rule]);
});

describe('a template that is a rule by now', () => {
  it('goes below the others, is an ordinary rule, and is known', async () => {
    const own = createRule(
      db,
      ruleCreate.parse({
        conditions: { amount: { direction: 'in' } },
        actions: { reviewed: true },
      }),
    );
    // In the order of the list, whatever the order they were picked in.
    const added = await add('pay', 'bank_fee');
    expect(added.map(({ name }) => name)).toEqual(['Bank fees', 'Pay']);
    expect((await rulesNow()).map(({ id }) => id)).toEqual([own, ...added].map(({ id }) => id));
    expect(added[0]).toMatchObject({ enabled: true, problems: [], stopProcessing: false });
    expect((await find('bank_fee')).ruleId).toBe(added[0]?.id);
    expect((await find('conversion_fee')).ruleId).toBeNull();
  });

  it('is not added twice', async () => {
    const [first] = await add('pay');
    expect(await add('pay')).toEqual([]);
    expect(await add('pay', 'mortgage')).toMatchObject([{ name: 'Mortgage payments' }]);
    expect((await rulesNow()).filter(({ name }) => name === 'Pay')).toEqual([first]);
  });

  it('is still known after it was changed, and offered again after it was deleted', async () => {
    const [rule] = await add('bank_fee');
    if (!rule) throw new Error('Not added');
    const changes = {
      name: 'What the bank takes',
      enabled: false,
      actions: { reviewed: true },
      conditions: {
        payee: { field: 'original', match: 'contains', groups: [['monthly', 'FEE'], ['extra']] },
        accountIds: [accountId],
      },
    };
    const { version } = rule;
    expect((await call('PATCH', `/${rule.id}`, { ...changes, version })).status).toBe(200);
    expect((await find('bank_fee')).ruleId).toBe(rule.id);
    expect(await add('bank_fee')).toEqual([]);

    await call('DELETE', `/${rule.id}`);
    expect((await find('bank_fee')).ruleId).toBeNull();
    expect(await add('bank_fee')).toHaveLength(1);
  });
});

describe('the category of a template', () => {
  const fees = { payeeName: 'Bank fee' };
  const isLeftOut = async (why: 'gone' | 'hidden') => {
    expect(await find('bank_fee')).toMatchObject({
      actions: fees,
      leftOut: { name: 'Account fees', why },
    });
    const [rule] = await add('bank_fee');
    expect(rule).toMatchObject({ actions: fees, problems: [] });
    expect(rule?.actions).not.toHaveProperty('categoryId');
  };

  it('is in the tree of a new database, for each that names one', async () => {
    for (const { key, leftOut, actions } of await list()) {
      expect(leftOut, key).toBeNull();
      expect(nameOf(actions.categoryId), key).toBe(templates[key].category?.name ?? null);
    }
  });

  it('is left out when it was merged into another', async () => {
    mergeCategory(db, idOf('Account fees'), idOf('Money costs'));
    await isLeftOut('gone');
  });

  it('is left out when it has another name or is hidden', async () => {
    const isIt = eq(categories.id, idOf('Account fees'));
    db.update(categories).set({ hidden: true }).where(isIt).run();
    await isLeftOut('hidden');
    await call('DELETE', `/${(await rulesNow())[0]?.id}`);
    db.update(categories).set({ hidden: false, name: 'Bank' }).where(isIt).run();
    await isLeftOut('gone');
  });

  it('is found where the owner moved it, but not one of several', async () => {
    const id = idOf('Account fees');
    const move = (which: string, parent: string) =>
      db
        .update(categories)
        .set({ parentId: idOf(parent) })
        .where(eq(categories.id, which))
        .run();
    move(id, 'Home');
    expect((await find('bank_fee')).actions.categoryId).toBe(id);
    const { id: _, ...copy } = db
      .select()
      .from(categories)
      .where(eq(categories.id, id))
      .get() as typeof categories.$inferSelect;
    db.insert(categories)
      .values({ ...copy, parentId: idOf('Fun') })
      .run();
    await isLeftOut('gone');
  });

  it('leaves every template with something to do', async () => {
    db.update(categories).set({ hidden: true }).run();
    const added = await add(...templateKeys);
    expect(added).toHaveLength(templateKeys.length);
    expect(added.flatMap(({ problems }) => problems)).toEqual([]);
  });
});

it('adds all or none, and refuses what is no template', async () => {
  const filler = ruleCreate.parse({
    conditions: { amount: { direction: 'in' } },
    actions: { reviewed: true },
  });
  for (let count = 1; count < mostRules; count++) createRule(db, filler);
  const { status, body } = await call('POST', '/templates', { keys: ['pay', 'mortgage'] });
  expect([status, body.error.code]).toEqual([422, 'too_many_rules']);
  expect(await rulesNow()).toHaveLength(mostRules - 1);
  for (const keys of [[], ['nothing']]) {
    expect((await call('POST', '/templates', { keys })).status).toBe(400);
  }
});
