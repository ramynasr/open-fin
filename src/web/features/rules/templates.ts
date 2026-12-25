import type { Lookup } from '../transactions/lookup';
import type { RuleValues } from './values';

/**
 * A rule to start from, for what many banks in Canada write. The owner sees it in the form, with the
 * transactions it finds, and saves it or not.
 */
export interface RuleTemplate {
  title: string;
  /** What it is for, and what is left to choose. */
  hint: string;
  /** Texts that differ between banks, in English and French. */
  texts: string[];
  match?: 'regex';
  direction?: 'in' | 'out';
  /** One of the categories that Open Fin starts with. The owner may have changed them since. */
  category?: string;
  payeeName?: string;
}

/** The first ones say more, so they come before those that are only about how the money moved. */
export const ruleTemplates: RuleTemplate[] = [
  {
    ...{ title: 'Pay', hint: 'What an employer deposits', direction: 'in', category: 'Pay' },
    // As part of a word, "paie" is in "paiement" too.
    ...{ match: 'regex', texts: ['\\bpayroll\\b', '\\bpaie\\b'] },
  },
  {
    ...{ title: 'Card payments', hint: 'On a card, what you paid off' },
    ...{
      direction: 'in',
      category: 'Card payment',
      texts: ['payment "thank you"', 'paiement merci'],
    },
  },
  {
    ...{ title: 'Bank fees', hint: 'Monthly, service and e-Transfer fees' },
    ...{ direction: 'out', category: 'Account fees' },
    texts: [
      ...['"monthly fee"', 'monthly account fee', '"service charge"', '"overdraft fee"'],
      ...['e-transfer fee', '"frais mensuels"', '"frais de service"'],
    ],
  },
  {
    ...{ title: 'Interest received', hint: 'What an account pays you' },
    ...{ direction: 'in', category: 'Savings interest' },
    ...{ match: 'regex', texts: ['\\binterest\\b', '\\bintérêts?\\b'] },
  },
  {
    ...{ title: 'Mortgage', hint: 'The regular payment', direction: 'out', category: 'Mortgage' },
    texts: ['mortgage', 'hypothèque', 'hypothécaire'],
  },
  {
    ...{ title: 'Cash from a machine', hint: 'Gives them all the payee “Cash”' },
    ...{ direction: 'out', payeeName: 'Cash' },
    texts: ['"atm withdrawal"', '"abm withdrawal"', 'retrait guichet'],
  },
  {
    ...{ title: 'e-Transfers', hint: 'To and from people. Choose a tag for them, for example' },
    texts: ['e-transfer', 'e-tfr', 'etrnsfr', '"virement interac"'],
  },
  {
    ...{ title: 'Bill payments', hint: 'Paid from your bank’s site. Choose what to do with them' },
    direction: 'out',
    texts: ['"online banking payment"', '"bill payment"', '"paiement de facture"'],
  },
  {
    ...{ title: 'Pre-authorised debits', hint: 'What others collect. Choose what to do with them' },
    direction: 'out',
    texts: [
      ...['pre-authorized', 'pre-authorised', 'preauthorized', 'preauthorised'],
      ...['"prélèvement automatique"', 'préautorisé'],
    ],
  },
];

/** What the form of a new rule starts with. */
export function startOf(template: RuleTemplate, { categories }: Lookup): Partial<RuleValues> {
  const {
    title,
    texts,
    match = 'contains',
    direction = 'any',
    category,
    payeeName = '',
  } = template;
  const [found, ...others] = [...categories.values()].filter(({ name }) => name === category);
  return {
    ...{ name: title, field: 'original', match, texts, direction, payeeName },
    categoryId: found && others.length === 0 ? found.id : null,
  };
}
