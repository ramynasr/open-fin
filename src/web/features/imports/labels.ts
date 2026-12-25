import { toIsoDate } from '@/shared/dates';
import type {
  DateOrder,
  Delimiter,
  ImportAction,
  ImportBatch,
  ImportBlocker,
  ImportCounts,
  ImportPreview,
  ImportRoute,
  ImportRow,
  Proposal,
  RowNote,
  RowProblem,
} from '@/shared/imports';
import { formatDate } from '@/web/lib/date-text';
import type { ColumnRole } from './column-roles';

export const proposalLabels: Record<Proposal, string> = {
  new: 'New',
  match: 'Matches',
  duplicate: 'Already here',
  deleted: 'Deleted before',
  invalid: 'Cannot be read',
};

export const actionLabel = (action: ImportAction, { proposal }: Pick<ImportRow, 'proposal'>) =>
  action === 'match'
    ? 'Match'
    : action === 'skip'
      ? 'Leave out'
      : proposal === 'deleted'
        ? 'Bring back'
        : proposal === 'new'
          ? 'Add'
          : 'Add as another';

export const problemLabels: Record<RowProblem, string> = {
  date: 'The date cannot be read',
  amount: 'The amount cannot be read',
  currency: 'The currency is not supported',
};

/** `amount_changed` is shown with the amounts. */
export const noteLabels: Record<Exclude<RowNote, 'amount_changed'>, string> = {
  split: 'You split it, and the amount is different now. Change the split yourself.',
  transfer: 'It is linked to a transfer, and the amount is different now. Change it yourself.',
  id_repeated: 'The bank gave its id to another row too, so the id is not used.',
};

/** What the owner is asked about the file, by subject and reason. */
const questions: Partial<Record<string, string>> = {
  'date missing': 'No column looks like the date. Which one is it?',
  'date several': 'More than one column has dates. Is this the one to go by?',
  'dateOrder unproven': 'These dates can be read in more than one way. Are these days right?',
  'dateOrder contradicted':
    'Other dates in the file only make sense with the day and the month the other way round. Are these days right?',
  'amount missing': 'No column looks like the amount. Which one is it?',
  'amount several': 'More than one column has amounts. Is this the money that moved?',
  'amount contradicted': 'The column of the amount looks like dates. Is this the money that moved?',
  'decimal unproven':
    'A comma or a point can mean cents or thousands here. Are these amounts right?',
  'decimal contradicted':
    'Other amounts in the file have their cents after the other mark. Are these amounts right?',
  'sign unproven':
    'Nothing in this file proves which way the money went. Did it go the way these rows say?',
  'sign contradicted':
    'The file also says otherwise about which way the money went. Did it go the way these rows say?',
  'sign reversal':
    'These rows go against the others of their kind, like a refund does. Did the money go the way they say?',
  'words unproven': 'Which way did the money go in rows with these words?',
  'bank unproven':
    'Open Fin has never seen a real file from this bank. Are the day, the payee and the direction of these rows right?',
};

/** Null for one that this page does not know. It cannot be settled here then. */
export const questionText = ({ about, reason }: ImportBlocker) =>
  questions[`${about} ${reason}`] ?? null;

const tasks: Partial<Record<string, string>> = {
  account: 'Choose an account',
  rows: 'Nothing in this file can be imported the way it is read now',
  date: 'Settle which column has the date',
  dateOrder: 'Check the days',
  amount: 'Settle which column has the amount',
  decimal: 'Check the cents',
  sign: 'Check which way the money went',
  words: 'Say which words mean money in and money out',
  bank: 'Check that the bank’s file is read the right way',
};

/** What is left to do before the import can be saved. */
export const taskText = ({ about, reason }: ImportBlocker) =>
  (questionText({ about, reason, lines: [], rows: 0 }) || reason === 'missing'
    ? tasks[about]
    : null) ?? `Something this page does not know is open (${about}, ${reason})`;

/** What the file says about an account: "Chequing ending in 4567", or the name it has there. */
export function routeName({ key, name }: Pick<ImportRoute, 'key' | 'name'>) {
  const [, ending] = /^(\d{4})#/.exec(key) ?? [];
  if (ending) return `${name ?? 'Account'} ending in ${ending}`;
  if (name) return key ? `${name} ${key}` : name;
  return key ? `Account ${key}` : 'This file';
}

/** How the file is read, unless the owner saved that before. */
export function sourceText({
  mapping,
  mappingFrom,
  bank,
}: Pick<ImportPreview, 'mapping' | 'mappingFrom' | 'bank'>) {
  if (bank) {
    const checked = bank.isVerified ? '' : ' That was not checked with a real file yet.';
    return `It looks like a file from ${bank.name}, so it is read the way that bank writes them.${checked}`;
  }
  if (mappingFrom === 'owner') return 'The file is read the way you chose.';
  return mapping?.format === 'ofx'
    ? 'This kind of file says itself what everything is.'
    : 'The columns were recognised by what is in them.';
}

export const roleLabels: Record<ColumnRole, string> = {
  none: 'Not used',
  date: 'Date',
  payee: 'Payee',
  memo: 'More details',
  amount: 'Amount',
  out: 'Money out',
  in: 'Money in',
  direction: 'In or out',
  CAD: 'Amount in CAD',
  USD: 'Amount in USD',
  balance: 'Balance after it',
  category: 'Category',
  tags: 'Tags',
  notes: 'Notes',
  status: 'Pending or posted',
  accountKey: 'Account number or name',
  accountName: 'Kind of account',
  currency: 'Currency',
  checkNumber: 'Cheque number',
  externalId: 'Bank id',
};

export const dateOrderLabels: Record<DateOrder, string> = {
  YMD: 'Year first, 2026-12-31',
  DMY: 'Day first, 31/12/2026',
  MDY: 'Month first, 12/31/2026',
};

export const statusLabels: Record<ImportBatch['status'], string> = {
  preview: 'Waiting for you',
  committed: 'Imported',
  undone: 'Undone',
  failed: 'Failed',
  discarded: 'Thrown away',
};

export const describeDays = (first: string | null, last: string | null) =>
  !first || !last
    ? null
    : first === last
      ? formatDate(first)
      : `${formatDate(first)} to ${formatDate(last)}`;

/** The owner's own day, which near midnight is not the one in the text of a moment. */
export const formatMoment = (moment: string) => formatDate(toIsoDate(new Date(moment)));

export const nameOf = ({ fileName }: Pick<ImportBatch, 'fileName'>) => fileName ?? 'Unnamed file';

const countNames: [keyof ImportCounts, string][] = [
  ['added', 'added'],
  ['restored', 'brought back'],
  ['matched', 'matched'],
  ['duplicate', 'already here'],
  ['deleted', 'deleted before'],
  ['skipped', 'left out'],
  ['invalid', 'not readable'],
];

/** For example "5 added, 2 already here". */
export const describeCounts = (counts: ImportCounts) =>
  countNames
    .filter(([key]) => counts[key] > 0)
    .map(([key, name]) => `${counts[key].toLocaleString('en-CA')} ${name}`)
    .join(', ') || 'Nothing in it';

export const decimalLabels = { '.': 'Point, 1,234.56', ',': 'Comma, 1.234,56' };

export const delimiterLabels: Record<Delimiter, string> = {
  ',': 'Commas',
  ';': 'Semicolons',
  '\t': 'Tabs',
  '|': 'Upright lines',
};
