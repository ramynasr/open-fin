import type { Db } from '../../../db/client.ts';
import type { CategoryKind, systemCategories } from '../../../shared/lists.ts';
import { nameKey } from '../../../shared/names.ts';
import type { CategoryRef } from '../../../shared/reference.ts';
import {
  type RuleTemplate,
  type TemplateKey,
  templateKeys,
} from '../../../shared/rule-templates.ts';
import {
  matchText,
  prepareRules,
  type RuleActions,
  type RuleConditions,
  type RuleItem,
  ruleCreate,
} from '../../../shared/rules.ts';
import { readCategories } from '../reference/service.ts';
import { findRules, readRows } from './run.ts';
import { createRule, listRules, readKnown, readStored } from './service.ts';

interface Template {
  name: string;
  example: string;
  direction: 'in' | 'out';
  /** How the bank text begins. No two templates share one, because that is how a rule is known. */
  starts: string[];
  /** Has at least one that needs no category, so that a rule is left without it. */
  actions: Omit<RuleActions, 'categoryId'>;
  category?: DefaultCategory;
}
/** One of the tree that a new database starts with. */
type DefaultCategory = { name: string } & (
  | { systemKey: (typeof systemCategories)[number] }
  | { under: string; kind: CategoryKind }
);

/*
 * Where the text goes on to say who was paid or who paid, the rule takes the payee from there and
 * adds a note. A name of its own would be the same for everybody.
 */
export const templates: Record<TemplateKey, Template> = {
  etransfer_sent: {
    name: 'e-Transfers sent',
    example: 'E-TRANSFER SENT ROBIN PUFFIN K7P2QX',
    direction: 'out',
    starts: [
      ...['e-Transfer sent', 'Interac e-Transfer sent', 'Interac e-Transfer to'],
      ...[
        'Interac etrnsfr sent',
        'Send e-Transfer',
        'Send e-tfr',
        'Virement Interac envoyé',
        'Virement Interac à',
      ],
    ],
    actions: { payeeFromText: true, addNote: 'e-Transfer sent' },
  },
  etransfer_received: {
    name: 'e-Transfers received',
    example: 'E-TRANSFER - AUTODEPOSIT WREN TEAL R3T9MB',
    direction: 'in',
    starts: [
      ...['e-Transfer received', 'e-Transfer - Autodeposit', 'e-Transfer Autodeposit'],
      ...[
        'Interac e-Transfer received',
        'Interac e-Transfer from',
        'Interac e-Transfer Autodeposit',
      ],
      ...['Interac etrnsfr recvd', 'Virement Interac reçu'],
    ],
    actions: { payeeFromText: true, addNote: 'e-Transfer received' },
  },
  preauthorised_debit: {
    name: 'Pre-authorised debits',
    example: 'PREAUTHORIZED DEBIT MOSSY PINE INS',
    direction: 'out',
    starts: [
      ...['Pre-authorized debit', 'Preauthorized debit', 'Pre-authorized payment'],
      ...[
        'Preauthorized payment',
        'Misc payment',
        'Débit préautorisé',
        'Paiement préautorisé',
        'Prélèvement automatique',
      ],
    ],
    actions: { payeeFromText: true, addNote: 'Pre-authorised debit' },
  },
  bill_payment: {
    name: 'Bill payments',
    example: 'ONLINE BILL PAYMENT COPPER KITE HYDRO',
    direction: 'out',
    starts: [
      ...['Bill payment', 'Online bill payment', 'Internet bill payment', 'Telephone bill payment'],
      ...['Online banking payment', 'Paiement de facture'],
    ],
    actions: { payeeFromText: true, addNote: 'Bill payment' },
  },
  cash_withdrawal: {
    name: 'Cash withdrawals',
    example: 'ATM WITHDRAWAL - QA004417',
    direction: 'out',
    starts: [
      ...['ATM withdrawal', 'ABM withdrawal', 'Cash withdrawal'],
      ...['Retrait au guichet', 'Retrait guichet'],
    ],
    actions: { payeeName: 'Cash' },
  },
  bank_fee: {
    name: 'Bank fees',
    example: 'MONTHLY FEE',
    direction: 'out',
    starts: [
      ...['Monthly fee', 'Monthly account fee', 'Account fee', 'Service charge', 'Overdraft fee'],
      ...['e-Transfer fee', 'Interac e-Transfer fee', 'Frais mensuels', 'Frais de service'],
    ],
    actions: { payeeName: 'Bank fee' },
    category: { name: 'Account fees', under: 'Money costs', kind: 'expense' },
  },
  conversion_fee: {
    name: 'Currency conversion fees',
    example: 'FOREIGN EXCHANGE FEE 2.5%',
    direction: 'out',
    starts: [
      ...['Foreign exchange fee', 'Foreign currency conversion fee', 'Foreign currency fee'],
      ...['Foreign transaction fee', 'Currency conversion fee', 'FX fee', 'Frais de conversion'],
    ],
    actions: { payeeName: 'Currency conversion fee' },
    category: { name: 'Account fees', under: 'Money costs', kind: 'expense' },
  },
  interest_charged: {
    name: 'Interest on a card',
    example: 'PURCHASE INTEREST 19.99%',
    direction: 'out',
    starts: [
      ...['Interest charge', 'Purchase interest', 'Cash advance interest'],
      "Frais d'intérêt",
    ],
    actions: { payeeName: 'Interest charged' },
    category: { name: 'Card interest', under: 'Money costs', kind: 'expense' },
  },
  interest_earned: {
    name: 'Interest earned',
    example: 'DEPOSIT INTEREST',
    direction: 'in',
    starts: [
      ...['Deposit interest', 'Savings interest', 'Credit interest', 'Interest credit'],
      ...['Interest paid', 'Interest earned', 'Intérêts créditeurs', 'Intérêt sur épargne'],
    ],
    actions: { payeeName: 'Interest earned' },
    category: { name: 'Savings interest', under: 'Income', kind: 'income' },
  },
  pay: {
    name: 'Pay',
    example: 'PAYROLL DEPOSIT MAPLE KETTLE LTD',
    direction: 'in',
    starts: [
      'Payroll',
      'Payroll deposit',
      'Direct deposit payroll',
      'Salary deposit',
      'Paie /',
      'Dépôt de paie',
      'Dépôt salaire',
    ],
    actions: { payeeFromText: true, addNote: 'Payroll deposit' },
    category: { name: 'Pay', under: 'Income', kind: 'income' },
  },
  mortgage: {
    name: 'Mortgage payments',
    example: 'MORTGAGE BOREAL HERON',
    direction: 'out',
    starts: [
      'Mortgage',
      'Mortgage payment',
      'Hypothèque',
      'Prêt hypothécaire',
      'Paiement hypothécaire',
    ],
    actions: { payeeFromText: true, addNote: 'Mortgage payment' },
    category: { name: 'Mortgage', under: 'Home', kind: 'expense' },
  },
  card_payment: {
    name: 'Payments to a card',
    example: 'PAYMENT - THANK YOU / PAIEMENT - MERCI',
    direction: 'in',
    starts: [
      ...['Payment - thank you', 'Payment thank you', 'Payment received - thank you'],
      ...['Payment received, thank you', 'Automatic payment - thank you'],
      ...['Paiement - merci', 'Paiement merci'],
    ],
    actions: { payeeName: 'Card payment' },
    category: { name: 'Card payment', systemKey: 'card_payment' },
  },
};

const conditionsOf = ({ starts, direction }: Template): RuleConditions => ({
  payee: { field: 'original', match: 'starts_with', groups: starts.map((text) => [text]) },
  amount: { direction },
});

/**
 * The category that a template means, by its name. One that was deleted, merged or renamed is not
 * replaced by another. One that the owner hid is left out too, unless the app itself relies on it.
 */
function findCategory(
  all: CategoryRef[],
  wanted: DefaultCategory,
): { id: string } | { why: 'gone' | 'hidden' } {
  if ('systemKey' in wanted) {
    return all.find(({ systemKey }) => systemKey === wanted.systemKey) ?? { why: 'gone' };
  }
  const same = (name: string | undefined, other: string) => nameKey(name ?? '') === nameKey(other);
  const named = all.filter(({ name, kind }) => same(name, wanted.name) && kind === wanted.kind);
  const inPlace = named.filter(({ parentId }) =>
    same(all.find(({ id }) => id === parentId)?.name, wanted.under),
  );
  // It may have moved, but of several with the name none is taken.
  const [found, other] = inPlace.length > 0 ? inPlace : named;
  if (!found || other) return { why: 'gone' };
  return found.hidden ? { why: 'hidden' } : found;
}

/** The rule that a template makes now. */
function fill(key: TemplateKey, categories: CategoryRef[]) {
  const template = templates[key];
  const { name, example, category } = template;
  const found = category && findCategory(categories, category);
  const isFound = found && 'id' in found;
  return {
    ...{ key, name, example, conditions: conditionsOf(template) },
    actions: { ...template.actions, ...(isFound && { categoryId: found.id }) },
    leftOut: found && !isFound ? { name: category.name, why: found.why } : null,
  };
}

/**
 * Finds the rule that a template has become. It is known by what it looks for, so it still is the
 * same one with another name, other actions, or some of its texts changed. A rule of the owner's own
 * with one of the texts counts as well: another for the same would only be in its way.
 */
function ruleFinder(rules: RuleItem[]) {
  const byText = new Map<string, string>();
  for (const { id, conditions } of rules) {
    for (const group of conditions?.payee?.groups ?? []) {
      const text = matchText(group.join(' '));
      if (!byText.has(text)) byText.set(text, id);
    }
  }
  return (key: TemplateKey): string | null => {
    const text = templates[key].starts.map(matchText).find((start) => byText.has(start));
    return byText.get(text ?? '') ?? null;
  };
}

const payeesShown = 5;

/** Every template, with what it would do and find now below the rules there are. */
export async function listTemplates(db: Db, signal?: AbortSignal): Promise<RuleTemplate[]> {
  const categories = readCategories(db);
  const findRule = ruleFinder(listRules(db));
  const filled = templateKeys.map((key) => fill(key, categories));
  // Of the rules above, only those that stop the others change what is found.
  const above = readStored(db).filter(({ enabled, stopProcessing }) => enabled && stopProcessing);
  const drafts = filled.map(({ key, conditions, actions }) => ({
    ...{ id: key, conditions, actions, stopProcessing: false, applyToManual: false },
  }));
  const book = prepareRules([...above, ...drafts], readKnown(db));
  const slow = new Set<string>();
  const rows = readRows(db);
  const matching = await findRules(book, rows, (id) => void slow.add(id), { signal });
  const counts = new Map<string, number>();
  const names = new Map<string, Set<string>>();
  for (const [index, row] of rows.entries()) {
    for (const { id, payeeOf } of matching[index] ?? []) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const own = names.get(id) ?? new Set();
      const name = own.size < payeesShown && payeeOf?.(row);
      if (name) names.set(id, own.add(name));
    }
  }
  return filled.map((template) => ({
    ...template,
    matched: slow.has(template.key) ? null : (counts.get(template.key) ?? 0),
    payees: [...(names.get(template.key) ?? [])],
    ruleId: findRule(template.key),
  }));
}

/**
 * Makes rules of templates, below those there are, all or none. One that has become a rule in the
 * meantime is passed over.
 */
export function addTemplates(db: Db, keys: TemplateKey[]): RuleItem[] {
  return db.transaction((tx) => {
    const categories = readCategories(tx);
    const findRule = ruleFinder(listRules(tx));
    return templateKeys
      .filter((key) => keys.includes(key) && !findRule(key))
      .map((key) => {
        const { name, conditions, actions } = fill(key, categories);
        return createRule(tx, ruleCreate.parse({ name, conditions, actions }));
      });
  });
}
