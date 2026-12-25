import { type Filter, recordLists } from '../filters.ts';
import { type CategoryKind, categoryKinds } from '../lists.ts';

/** What the search box knows: for the parser, the suggestions and the help alike. */

export type RecordField = keyof typeof recordLists;

export const fields = {
  category: 'A category and what is under it',
  payee: 'Who was paid, or who paid',
  account: 'An account',
  tag: 'A tag',
  amount: 'A size, whichever way the money went',
  date: 'A day, a period or a range',
  kind: 'Income, spending or transfers',
  is: 'Only what is in this state',
  not: 'Only what is not in this state',
  has: 'Only what has files',
} as const;
export type FieldName = keyof typeof fields;

export const isField = (name: string): name is FieldName => Object.hasOwn(fields, name);
export const isRecordField = (name: string): name is RecordField =>
  Object.hasOwn(recordLists, name);

/** The words for the kinds of category. "Expense" is what the rest of the app stores. */
export const kindWords = { income: 'income', expense: 'spending', transfer: 'transfer' } as const;
export const readKind = (text: string): CategoryKind | undefined => {
  const word = text.toLowerCase().replace(/s$/, '');
  return categoryKinds.find((kind) => word === kind || word === kindWords[kind]);
};

/** What `has:` can be followed by. "Files" is read as well. */
export const fileWord = 'file';
export const isFileWord = (text: string) => /^files?$/i.test(text);

interface State {
  label: string;
  is: Filter;
  /** Missing when a filter cannot say the opposite. */
  not?: Filter;
}

export const states = {
  pending: {
    label: 'Not settled at the bank yet',
    is: { status: 'pending' },
    not: { status: 'cleared' },
  },
  cleared: { label: 'Settled', is: { status: 'cleared' }, not: { status: 'pending' } },
  reviewed: { label: 'Reviewed', is: { reviewed: true }, not: { reviewed: false } },
  flagged: { label: 'With a flag', is: { flagged: true }, not: { flagged: false } },
  uncategorised: {
    label: 'Without a category',
    is: { uncategorised: true },
    not: { uncategorised: true, exclude: ['categories'] },
  },
  untagged: {
    label: 'Without a tag',
    is: { untagged: true },
    not: { untagged: true, exclude: ['tags'] },
  },
  in: { label: 'Money in', is: { direction: 'in' }, not: { direction: 'out' } },
  out: { label: 'Money out', is: { direction: 'out' }, not: { direction: 'in' } },
  spending: { label: 'Counts as spending in reports', is: { countsAs: 'expense' } },
  income: { label: 'Counts as income in reports', is: { countsAs: 'income' } },
  refund: { label: 'Money back from spending', is: { countsAs: 'expense', direction: 'in' } },
  transfer: {
    label: 'Between accounts',
    is: { kinds: ['transfer'] },
    not: { kinds: ['income', 'expense'] },
  },
  'in-reports': {
    label: 'Not left out of reports',
    is: { inReports: true },
    not: { inReports: false },
  },
} satisfies Record<string, State>;
export type StateName = keyof typeof states;

export const readState = (text: string): State | undefined => {
  const name = text.toLowerCase().replace('uncategorized', 'uncategorised');
  return Object.hasOwn(states, name) ? states[name as StateName] : undefined;
};
