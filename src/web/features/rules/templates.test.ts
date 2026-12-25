import { expect, it } from 'vitest';
import { addDefaultCategories } from '@/db/default-categories';
import { prepareRules, type RuleRow, runRules } from '@/shared/rules';
import { testId, testReference } from '@/web/lib/testing';
import { toLookup } from '../transactions/lookup';
import { ruleTemplates, startOf } from './templates';
import { emptyValues, partsOf, readValues } from './values';

/** What banks in Canada write, with invented names, and the template that is for it. */
const texts: [text: string, amount: number, template: string | null][] = [
  ['Payroll Deposit PUFFIN PAYROLL LTD', 215_000, 'Pay'],
  ['Paie / ACME WIDGETS', 184_055, 'Pay'],
  ['PAYMENT - THANK YOU / PAIEMENT - MERCI', 25_000, 'Card payments'],
  ['PAYMENT RECEIVED - THANK YOU', 25_000, 'Card payments'],
  ['Monthly fee', -1195, 'Bank fees'],
  ['FRAIS MENSUELS', -395, 'Bank fees'],
  ['INTERAC e-Transfer fee', -100, 'Bank fees'],
  ['Deposit interest', 112, 'Interest received'],
  ['Intérêt sur épargne', 112, 'Interest received'],
  ['Mortgage BOREAL HERON', -145_000, 'Mortgage'],
  ['ATM withdrawal - XX000000', -6000, 'Cash from a machine'],
  ['Retrait au guichet', -6000, 'Cash from a machine'],
  ['e-Transfer sent ROBIN EXAMPLE X0X0X0', -6000, 'e-Transfers'],
  ['e-Transfer - Autodeposit ROBIN EXAMPLE X0X0X0', 6000, 'e-Transfers'],
  ['SEND E-TFR ***x0x', -6000, 'e-Transfers'],
  ['Virement Interac à ROBIN', -6000, 'e-Transfers'],
  ['Online Banking payment - 0000 MOSSY PINE HYDRO', -12_055, 'Bill payments'],
  ['Paiement de facture / MOSSY PINE', -12_055, 'Bill payments'],
  ['PREAUTHORIZED DEBIT TEAL ACORN GYM', -4500, 'Pre-authorised debits'],
  ['Pre-Authorized Payment TEAL ACORN GYM', -4500, 'Pre-authorised debits'],
  ['Prélèvement automatique TEAL ACORN', -4500, 'Pre-authorised debits'],
  // Near enough to be mistaken for one of them.
  ['PAIEMENT FACTICE BOUTIQUE', 2000, null],
  ['PAYROLL SOFTWARE SHOP', -2000, null],
  ['PINTEREST ADS', -2000, null],
  ['HOLLOW OAK GROCER', -6418, null],
  ['Online Banking transfer - 0000', 50_000, null],
];

const lookup = toLookup(testReference);
const known = { accountIds: new Set<string>(), tagIds: new Set<string>(), categories: new Map() };
/** The titles of the templates whose rules find a row. */
function found(text: string, amount: number) {
  const row: RuleRow = {
    ...{ accountId: testId(1), amount, payeeName: null, originalDescription: text },
    ...{ categoryId: null, tagIds: [], notes: null, reviewed: false, isManual: false },
    ...{ excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] },
    ...{ manualFields: [], isLinked: false },
  };
  return ruleTemplates.flatMap((template) => {
    const { conditions } = partsOf({ ...emptyValues, ...startOf(template, lookup) });
    const rule = { id: testId(9), stopProcessing: false, applyToManual: false };
    const book = prepareRules([{ ...rule, conditions, actions: { addNote: 'found' } }], known);
    return runRules(book, row)?.changes.notes ? [template.title] : [];
  });
}

it.each(texts)('%s', (text, amount, template) => {
  expect(found(text, amount)[0] ?? null).toBe(template);
});

it('has a text for each, and every one can be saved once it does something', () => {
  const used = new Set(texts.map(([, , template]) => template));
  for (const template of ruleTemplates) {
    expect(used).toContain(template.title);
    const values = { ...emptyValues, ...startOf(template, lookup), addNote: 'x' };
    expect(readValues(values).errors, template.title).toEqual({});
  }
});

it('names categories that every new database has', () => {
  const names: string[] = [];
  const insert = {
    values: (value: { name: string }) => {
      names.push(value.name);
      return { returning: () => ({ get: () => ({ id: value.name }) }) };
    },
  };
  const none = { from: () => ({ limit: () => ({ get: () => undefined }) }) };
  const db = {
    ...{ select: () => none, insert: () => insert },
    transaction: (run: () => void) => run(),
  };
  addDefaultCategories(db as never);
  const wanted = ruleTemplates.flatMap(({ category }) => category ?? []);
  expect(wanted.length).toBeGreaterThan(3);
  expect(names).toEqual(expect.arrayContaining(wanted));
});

it('leaves the category open where the owner has none or two by that name', () => {
  const pay = ruleTemplates.find(({ title }) => title === 'Pay');
  if (!pay) throw new Error('No such template');
  expect(startOf(pay, lookup)).toMatchObject({ categoryId: testId(16), direction: 'in' });
  const { categories } = testReference;
  const without = categories.filter(({ name }) => name !== 'Pay');
  const own = categories.find(({ name }) => name === 'Pay');
  const twice = own ? [...categories, { ...own, id: testId(19) }] : [];
  for (const some of [without, twice]) {
    const changed = toLookup({ ...testReference, categories: some });
    expect(startOf(pay, changed)).toMatchObject({ categoryId: null });
  }
});
