import type { CsvMapping, ImportColumn } from '@/shared/imports';
import { foldText } from '@/shared/names';

/**
 * What a column can hold. The owner gives each column one of these; a `CsvMapping` turns it round and
 * names the column of each.
 */
export const columnRoles = [
  ...['none', 'date', 'payee', 'memo', 'amount', 'out', 'in', 'direction', 'CAD', 'USD'],
  ...['balance', 'category', 'tags', 'notes', 'status', 'accountKey', 'accountName'],
  ...['currency', 'checkNumber', 'externalId'],
] as const;
export type ColumnRole = (typeof columnRoles)[number];

/** Fields of the mapping that name one column, and those that name several. */
const singles = [
  ...['date', 'balance', 'category', 'tags', 'notes', 'status', 'currency'],
  ...['checkNumber', 'externalId', 'accountName'],
] as const;
const lists = ['payee', 'memo', 'accountKey'] as const;
type Amount = CsvMapping['amount'];

/** Stands for the other column of a pair while the owner has only chosen one. Never sent. */
const notChosen = -1;

function amountRole(amount: Amount, column: number): ColumnRole | undefined {
  switch (amount?.kind) {
    case 'signed':
      return amount.column === column ? 'amount' : undefined;
    case 'debitCredit':
      return amount.debit === column ? 'out' : amount.credit === column ? 'in' : undefined;
    case 'typed':
      return amount.column === column ? 'amount' : amount.type === column ? 'direction' : undefined;
    case 'perCurrency':
      return (['CAD', 'USD'] as const).find((currency) => amount.columns[currency] === column);
    default:
      return undefined;
  }
}

export const roleOf = (mapping: CsvMapping, column: number): ColumnRole =>
  singles.find((role) => mapping[role] === column) ??
  lists.find((role) => mapping[role].includes(column)) ??
  amountRole(mapping.amount, column) ??
  'none';

/**
 * The mapping with another role for a column. A bank's column can be used for two things, such as a
 * payee that also says the direction. Only the use on screen, which is that of `roleOf`, is taken
 * away.
 */
export function withRole(mapping: CsvMapping, column: number, role: ColumnRole): CsvMapping {
  const next = { ...mapping };
  const others = (columns: number[]) => columns.filter((other) => other !== column);
  const before = roleOf(mapping, column);
  const singleBefore = singles.find((name) => name === before);
  const listBefore = lists.find((name) => name === before);
  if (singleBefore) next[singleBefore] = null;
  else if (listBefore) next[listBefore] = others(next[listBefore]);
  else next.amount = withoutColumn(next.amount, column);

  const single = singles.find((name) => name === role);
  const list = lists.find((name) => name === role);
  if (single) next[single] = column;
  else if (list) next[list] = [...others(next[list]), column];
  else next.amount = withAmount(next.amount, column, role);
  return next;
}

function withoutColumn(amount: Amount, column: number): Amount {
  const role = amountRole(amount, column);
  if (!amount || !role) return amount;
  if (amount.kind === 'debitCredit') {
    const { debit, credit } = amount;
    const rest = role === 'out' ? { debit: notChosen, credit } : { debit, credit: notChosen };
    return Math.max(rest.debit, rest.credit) === notChosen ? null : { kind: amount.kind, ...rest };
  }
  if (amount.kind === 'typed') {
    if (role === 'amount') return { ...amount, column: notChosen };
    return amount.column === notChosen ? null : { kind: 'signed', column: amount.column };
  }
  if (amount.kind === 'perCurrency') {
    const columns = Object.fromEntries(
      Object.entries(amount.columns).filter(([, other]) => other !== column),
    );
    return Object.keys(columns).length > 0 ? { kind: amount.kind, columns } : null;
  }
  return null;
}

function withAmount(amount: Amount, column: number, role: ColumnRole): Amount {
  const pair = amount?.kind === 'debitCredit' ? amount : { debit: notChosen, credit: notChosen };
  switch (role) {
    case 'amount':
      return amount?.kind === 'typed' ? { ...amount, column } : { kind: 'signed', column };
    case 'out':
      return { ...pair, kind: 'debitCredit', debit: column };
    case 'in':
      return { ...pair, kind: 'debitCredit', credit: column };
    case 'direction': {
      if (amount?.kind === 'typed' && amount.type === column) return amount;
      const size =
        amount?.kind === 'signed' || amount?.kind === 'typed' ? amount.column : notChosen;
      // Only the owner knows what the words of the bank mean, so each of them is asked about.
      return { kind: 'typed', column: size, type: column, out: [], in: [] };
    }
    case 'CAD':
    case 'USD': {
      const others = amount?.kind === 'perCurrency' ? amount.columns : {};
      return { kind: 'perCurrency', columns: { ...others, [role]: column } };
    }
    default:
      return amount;
  }
}

/**
 * The other column of a pair, while only one is chosen. The server cannot be asked about half a
 * pair. Whatever else a mapping lacks is for the server to say.
 */
export function missingHalf({ amount }: CsvMapping): 'amount' | 'in' | 'out' | null {
  if (amount?.kind === 'typed') return amount.column === notChosen ? 'amount' : null;
  if (amount?.kind !== 'debitCredit') return null;
  return amount.credit === notChosen ? 'in' : amount.debit === notChosen ? 'out' : null;
}

/** All the words that say a direction, with what each means. Null for one that has no place yet. */
export function directionWords(
  { amount }: CsvMapping,
  columns: ImportColumn[],
): { word: string; way: 'in' | 'out' | null }[] {
  if (amount?.kind !== 'typed') return [];
  const has = (words: string[], word: string) => words.map(foldText).includes(foldText(word));
  const found = columns[amount.type]?.words ?? [];
  return found.map((word) => ({
    word,
    way: has(amount.out, word) ? 'out' : has(amount.in, word) ? 'in' : null,
  }));
}

export function withWord(mapping: CsvMapping, word: string, way: 'in' | 'out'): CsvMapping {
  const { amount } = mapping;
  if (amount?.kind !== 'typed') return mapping;
  const without = (words: string[]) => words.filter((other) => foldText(other) !== foldText(word));
  const next = { ...amount, out: without(amount.out), in: without(amount.in) };
  next[way].push(word);
  return { ...mapping, amount: next };
}
