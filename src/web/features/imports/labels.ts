import { toIsoDate } from '@/shared/dates';
import { idSchema } from '@/shared/ids';
import type {
  BalanceLeftOut,
  DateOrder,
  Delimiter,
  FolderFileState,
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

export const actionLabel = (
  action: ImportAction,
  {
    proposal,
    rowNotes,
    existing,
  }: Pick<ImportRow, 'proposal' | 'rowNotes'> & Partial<Pick<ImportRow, 'existing'>>,
) =>
  action === 'match'
    ? 'Match'
    : action === 'skip'
      ? 'Leave out'
      : proposal === 'deleted' && !rowNotes.includes('id_reused') && !existing?.inOtherCurrency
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
  other_currency:
    'You moved it to an account in another currency, so it stays as it is. Add this row if it is another one.',
  id_repeated: 'The bank gave its id to another row too, so the id is not used.',
  id_reused:
    'It has the id of a transaction that is already here, but not all else is the same. Add it if it is another one.',
  differs:
    'The transaction it was exported from has another day, amount or account here now. Adding this row makes a new one of it.',
  split_part:
    'The file has only a part of this split, so the amount is not all of it. The rest does not come in.',
  far_ahead: 'The day is more than a year from now. Leave the row out if that is a mistake.',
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
  'amount contradicted':
    'The amounts of these rows look like dates, or the rows are laid out another way than the rest. Is this the money that moved?',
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
  'rows unread': 'These rows have money in them but cannot be read. Import the file without them?',
};

type Named = Pick<ImportBlocker, 'about' | 'reason' | 'account'>;

/** Null for one that this page does not know. It cannot be settled here then. */
export const questionText = ({ about, reason }: Named) => questions[`${about} ${reason}`] ?? null;

/** Which account in the file a question is about, when the file has more than one. */
export function accountText({ account }: Named, routes: ImportRoute[]): string | null {
  if (!account?.accountKey || routes.length < 2) return null;
  const { accountKey: key, currency } = account;
  const own = routes.filter((route) => route.key === key);
  const { name = null } = own.find((route) => route.currency === currency) ?? own[0] ?? {};
  const text = name ? routeName({ key, name }) : `account ${endingText(key)}`;
  return own.length < 2 || !currency ? text : `${text} in ${currency}`;
}

const settled: Partial<Record<ImportBlocker['about'], string>> = {
  ...{ date: 'the column with the date', dateOrder: 'the days', decimal: 'the cents' },
  ...{ amount: 'the column with the amount', words: 'the words' },
};
/** What has to be settled before a question can be answered. */
export const waitText = ({ waitsFor }: ImportBlocker) =>
  waitsFor.length === 0
    ? null
    : `Settle ${listOf(waitsFor.map((about) => settled[about] ?? 'the other questions'))} first. That can change these rows.`;

/** "a", "a and b", "a, b and c" */
export const listOf = (names: (string | number)[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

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
export function taskText(blocker: ImportBlocker, routes: ImportRoute[]) {
  const { about, reason } = blocker;
  if (about === 'rows' && reason === 'unread') return 'Look at the rows that cannot be read';
  const task = questionText(blocker) || reason === 'missing' ? tasks[about] : null;
  if (!task) return `Something this page does not know is open (${about}, ${reason})`;
  const account = accountText(blocker, routes);
  return account ? `${task} in ${account}` : task;
}

/** A number is kept as its last four digits, "#" and three letters. */
const endingText = (key: string) => key.replace(/^(\d{4})#.*$/, 'ending in $1');

/** The app's own export names an account by its id, which says nothing to anybody. */
const isId = (key: string) => idSchema.safeParse(key).success;

/** What the file says about an account: "Chequing ending in 4567", or the name it has there. */
export const routeName = ({ key, name }: Pick<ImportRoute, 'key' | 'name'>) =>
  isId(key) && name
    ? name
    : key || name
      ? `${name ?? 'Account'} ${endingText(key)}`.trim()
      : 'This file';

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
  if (mapping?.format === 'open-fin') {
    return 'This is an export of Open Fin, so nothing has to be guessed. Payees, categories, tags, notes and splits come in as they were, and your rules do not change them.';
  }
  if (mappingFrom === 'owner') return 'The file is read the way you chose.';
  return mapping?.format === 'ofx'
    ? 'This kind of file says itself what everything is.'
    : 'The columns were recognised by what is in them.';
}

/** Why a balance in the file is not used, after "It". */
export const balanceLabels: Record<BalanceLeftOut['reason'], string> = {
  left: 'is above zero, which can be what is left to spend',
  available: 'is only what is available, which can differ from what is there',
};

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
  failed: 'Upload it again',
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

const time = new Intl.DateTimeFormat('en-CA', { timeStyle: 'short' });
export const formatTime = (moment: string) => time.format(new Date(moment));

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
export const describeCounts = (counts: Partial<ImportCounts>) =>
  countNames
    .flatMap(([key, name]) => {
      const count = counts[key] ?? 0;
      return count > 0 ? `${count.toLocaleString('en-CA')} ${name}` : [];
    })
    .join(', ') || 'Nothing in it';

export const decimalLabels = { '.': 'Point, 1,234.56', ',': 'Comma, 1.234,56' };

export const delimiterLabels: Record<Delimiter, string> = {
  ',': 'Commas',
  ';': 'Semicolons',
  '\t': 'Tabs',
  '|': 'Upright lines',
};

export const folderFileText = (state: FolderFileState, message: string | null) =>
  message ?? (state === 'new' ? 'Not read yet, as it may still be written.' : 'It cannot be read.');
