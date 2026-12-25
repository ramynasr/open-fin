import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type ImportColumn,
  type ImportMapping,
  type ImportQuestion,
  importMapping,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { amountColumns } from './columns.ts';

/** The accounts that the rows go to, with their kinds. */
export type AccountKinds = Record<string, AccountKind>;

/** A question that is settled, and the reading of the file it is settled for. */
export interface Answer extends Pick<ImportQuestion, 'about' | 'reason'> {
  /** The part of the mapping that the question is about. */
  reading: string;
  accounts: AccountKinds;
}

/** How a file is read now. */
export interface Reading {
  mapping: ImportMapping;
  columns: ImportColumn[];
  accounts: AccountKinds;
  /** The balance proves that money went the other way. */
  isOpposed: boolean;
}

/** Every account can differ in these, so they are settled for some accounts and not for others. */
export const isPerAccount = (about: ImportQuestion['about']) =>
  about === 'sign' || about === 'bank';

function readingOf(
  about: ImportQuestion['about'],
  { mapping, columns, isOpposed }: Omit<Reading, 'accounts'>,
): string {
  // Always with the same fields in the same order.
  if (about === 'bank') return JSON.stringify(importMapping.parse(mapping));
  if (mapping.format === 'ofx') return JSON.stringify([mapping.negate]);
  const { delimiter, date, dateOrder, amount, decimal, negate } = mapping;
  const parts = {
    date: () => [date],
    dateOrder: () => [date, dateOrder],
    amount: () => [amount],
    decimal: () => [amountColumns(amount), decimal],
    // Whoever insists against such a proof does not do so for a file without one.
    sign: () => [amount, negate, isOpposed],
    words: () => {
      if (amount?.kind !== 'typed') return [];
      const placed = new Set([...amount.out, ...amount.in].map(foldText));
      const { words = [] } = columns[amount.type] ?? {};
      return [amount, words.filter((word) => !placed.has(foldText(word))).sort()];
    },
  };
  return JSON.stringify([delimiter, ...parts[about]()]);
}

/** Notes what the owner says is right. Only a question that is asked can be answered. */
export function addAnswers(
  before: Answer[],
  given: Pick<Answer, 'about' | 'reason'>[],
  asked: ImportQuestion[],
  reading: Reading,
): Answer[] {
  const { accounts } = reading;
  return joinAnswers(
    before,
    given
      .filter((answer) => asked.some((question) => isAlike(answer, question)))
      .map(({ about, reason }) => ({
        about,
        reason,
        reading: readingOf(about, reading),
        accounts,
      })),
  );
}

/**
 * What is still open. A column that is missing has to be chosen, so no answer settles that. What can
 * differ from account to account is only asked about those without an answer, with their `rows`.
 */
export function openQuestions(
  asked: ImportQuestion[],
  answers: Answer[],
  reading: Reading,
  rows: { line: number; accountId: string }[],
): ImportQuestion[] {
  return asked.flatMap((question) => {
    const given = answers.filter(
      (answer) =>
        isAlike(answer, question) && answer.reading === readingOf(question.about, reading),
    );
    if (question.reason === 'missing') return question;
    if (!isPerAccount(question.about)) return given.length > 0 ? [] : question;
    const open = new Set(
      Object.entries(reading.accounts).flatMap(([id, kind]) =>
        given.some(({ accounts }) => accounts[id] === kind) ? [] : id,
      ),
    );
    if (given.length > 0 && open.size === 0) return [];
    const own = new Set(rows.flatMap(({ line, accountId }) => (open.has(accountId) ? line : [])));
    const lines = question.lines.filter((line) => own.has(line));
    return lines.length > 0
      ? { ...question, lines, rows: Math.min(question.rows, own.size) }
      : question;
  });
}

/**
 * What a profile keeps for the next file: the owner's answers, and that dates, decimals and signs are
 * written as they were in this one, whether the owner said so or the file proved it. A file that
 * proves another order of dates or another decimal mark is asked about each time.
 */
export function answersToKeep(answers: Answer[], reading: Reading): Answer[] {
  const known = (['dateOrder', 'decimal', 'sign'] as const).map((about) => ({
    ...{ about, reason: 'unproven' as const, accounts: reading.accounts },
    reading: readingOf(about, { ...reading, isOpposed: false }),
  }));
  const own = answers.filter(
    ({ about, reason, ...answer }) =>
      (reason !== 'contradicted' || about === 'sign') &&
      answer.reading === readingOf(about, reading),
  );
  return joinAnswers(own, known);
}

const isAlike = (a: Pick<Answer, 'about' | 'reason'>, b: Pick<Answer, 'about' | 'reason'>) =>
  a.about === b.about && a.reason === b.reason;

/** Another account, or one of another kind, can write money out the other way round. */
const isFor = ({ accounts }: Answer, now: AccountKinds) =>
  Object.entries(now).every(([id, kind]) => accounts[id] === kind);

export function joinAnswers(before: Answer[], added: Answer[]): Answer[] {
  const isNew = (answer: Answer) =>
    !added.some(
      (other) =>
        isAlike(answer, other) && answer.reading === other.reading && isFor(other, answer.accounts),
    );
  return [...before.filter(isNew), ...added];
}
