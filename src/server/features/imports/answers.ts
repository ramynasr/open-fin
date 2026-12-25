import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type FileAccount,
  type ImportColumn,
  type ImportMapping,
  type ImportQuestion,
  importMapping,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { amountColumns } from './columns.ts';
import type { Examined, Sign } from './examine.ts';

/** The accounts that the rows go to, with their kinds. */
export type AccountKinds = Record<string, AccountKind>;

/** An account in the file, and the one here that its rows go to. */
export interface RoutedAccount {
  key: string;
  currency: string | null;
  id: string;
  kind: AccountKind;
}

/** What the owner says is right as the file is read now. */
export type GivenAnswer = Pick<ImportQuestion, 'about' | 'reason' | 'account'>;

/** A question that is settled, and the reading of the file it is settled for. */
export interface Answer extends Pick<ImportQuestion, 'about' | 'reason'> {
  /** The part of the mapping that the question is about. */
  reading: string;
  /** Only for what can differ from account to account. Then it counts for this one and its kind. */
  account?: RoutedAccount;
}

/** How a file is read now. */
export interface Reading {
  mapping: ImportMapping;
  columns: ImportColumn[];
  signs: Sign[];
  /** All that the file has. */
  accounts: FileAccount[];
  /** Null while nobody has chosen one. */
  routed: (account: FileAccount) => RoutedAccount | null;
}

export type Asked = Pick<ImportQuestion, 'about' | 'reason' | 'account'>;

/** What the owner has to settle first, as the answer is about that too. */
const comesAfter: Partial<Record<ImportQuestion['about'], ImportQuestion['about'][]>> = {
  sign: ['date', 'dateOrder', 'amount', 'decimal', 'words'],
  bank: ['date', 'dateOrder', 'amount', 'decimal', 'words'],
};

/** Every account can differ in these, so they are settled for one account at a time. */
export const isPerAccount = ({ about }: Pick<ImportQuestion, 'about'>) =>
  about === 'sign' || about === 'bank';

/** The open questions that another one has to wait for. */
export const waitsFor = ({ about }: Asked, open: Asked[]) => [
  ...new Set(
    open.flatMap((other) => (comesAfter[about]?.includes(other.about) ? other.about : [])),
  ),
];

const isSame = (a: FileAccount | undefined, b: FileAccount | undefined) =>
  a?.accountKey === b?.accountKey && a?.currency === b?.currency;

function readingOf({ about, account }: Asked, { mapping, columns, signs }: Reading): string {
  // Always with the same fields in the same order.
  if (about === 'bank') return JSON.stringify(importMapping.parse(mapping));
  if (mapping.format === 'ofx') return JSON.stringify([mapping.negate]);
  if (mapping.format === 'open-fin') return '';
  const { delimiter, skipRows, hasHeader, date, dateOrder, amount, decimal, negate } = mapping;
  const parts = {
    date: () => [date],
    dateOrder: () => [date, dateOrder],
    amount: () => [amount],
    decimal: () => [amountColumns(amount), decimal],
    // Whoever insists against a balance does not do so for a file without one, and whoever looked at
    // posted rows has not seen a pending one.
    sign: () => {
      const sign = signs.find((sign) => isSame(sign.account, account));
      const [isOpposed, hasPendingIn] = [!!sign?.isOpposed, !!sign?.hasPendingIn];
      return [amount, negate, date, dateOrder, isOpposed, hasPendingIn];
    },
    words: () => {
      if (amount?.kind !== 'typed') return [];
      const placed = new Set([...amount.out, ...amount.in].map(foldText));
      const { words = [] } = columns[amount.type] ?? {};
      return [amount, words.filter((word) => !placed.has(foldText(word))).sort()];
    },
    // Anything that says which rows there are, and which of them can be read.
    rows: () => [skipRows, hasHeader, date, dateOrder, amount, decimal],
  };
  return JSON.stringify([delimiter, ...parts[about]()]);
}

/** The answer to a question as the file is read now, or null when its account is not chosen yet. */
function answerTo({ about, reason, account }: Asked, reading: Reading): Answer | null {
  const answer = { about, reason, reading: readingOf({ about, reason, account }, reading) };
  if (!account) return answer;
  const routed = reading.routed(account);
  return routed && { ...answer, account: routed };
}

const isAlike = (a: Answer, b: Answer) =>
  a.about === b.about &&
  a.reason === b.reason &&
  a.reading === b.reading &&
  a.account?.key === b.account?.key &&
  a.account?.currency === b.account?.currency &&
  a.account?.id === b.account?.id &&
  a.account?.kind === b.account?.kind;

/** Whether a question is settled. A column that is missing has to be chosen, so that never is. */
function isSettled(question: Asked, answers: Answer[], reading: Reading): boolean {
  const wanted = question.reason === 'missing' ? null : answerTo(question, reading);
  return wanted !== null && answers.some((answer) => isAlike(answer, wanted));
}

/** What is still open. */
export const openQuestions = <T extends Asked>(
  asked: T[],
  answers: Answer[],
  reading: Reading,
): T[] => asked.filter((question) => !isSettled(question, answers, reading));

/**
 * Notes what the owner says is right. Only a question that is asked can be answered, and only when
 * nothing that it depends on is open, or the owner would agree to a reading that is still to change.
 */
export function addAnswers(
  before: Answer[],
  given: GivenAnswer[],
  { asked, known, reading }: { asked: ImportQuestion[]; known: Answer[]; reading: Reading },
): Answer[] {
  const wanted = asked.filter((question) =>
    given.some(
      ({ about, reason, account }) =>
        about === question.about && reason === question.reason && isSame(account, question.account),
    ),
  );
  let answers = before;
  // First those that others wait for.
  for (const isLast of [false, true]) {
    const open = openQuestions(asked, [...known, ...answers], reading);
    const added = wanted
      .filter((question) => isLate(question) === isLast && waitsFor(question, open).length === 0)
      .flatMap((question) => answerTo(question, reading) ?? []);
    answers = joinAnswers(answers, added);
  }
  return answers;
}
const isLate = (question: Asked) => question.about in comesAfter;

/**
 * What an import teaches about the next file: the owner's answers, and what the file itself proved.
 * Not what an earlier import taught, as that can be undone.
 *
 * Whoever insists against proof does so for that file only: against a balance that goes the other
 * way, or another order of dates or decimal mark that the file proves. Neither does anybody agree to
 * leave out rows of files to come. What was said about pending rows is only kept for posted ones.
 */
export function answersToKeep(
  answers: Answer[],
  proven: Examined['proven'],
  reading: Reading,
): Answer[] {
  const isKept = ({ about, reason, account, ...answer }: Answer) => {
    if (about === 'rows') return false;
    if (!isPerAccount({ about })) {
      return reason !== 'contradicted' && answer.reading === readingOf({ about, reason }, reading);
    }
    const own =
      about === 'sign'
        ? reading.signs.flatMap((sign) => (sign.isOpposed ? [] : sign.account))
        : reading.accounts;
    return own.some((one) => {
      const now = answerTo({ about, reason, account: one }, reading);
      return now !== null && isAlike({ about, reason, account, ...answer }, now);
    });
  };
  const signs = reading.signs.map((sign) => ({ ...sign, hasPendingIn: false }));
  const lasting = (answer: Answer): Answer => {
    const own = signs.find(({ account }) => {
      const now = answerTo({ ...answer, account }, reading);
      return answer.about === 'sign' && now !== null && isAlike(answer, now);
    });
    return (own && answerTo({ ...answer, account: own.account }, { ...reading, signs })) ?? answer;
  };
  const known: Asked[] = [
    ...proven.map((about) => ({ about, reason: 'unproven' as const })),
    ...reading.signs
      .filter(({ isProven }) => isProven)
      .map(({ account }) => ({ about: 'sign' as const, reason: 'unproven' as const, account })),
  ];
  return joinAnswers(
    answers.filter(isKept).map(lasting),
    known.flatMap((question) => answerTo(question, reading) ?? []),
  );
}

export const joinAnswers = (before: Answer[], added: Answer[]): Answer[] => [
  ...before.filter((answer) => !added.some((other) => isAlike(answer, other))),
  ...added,
];

/** Whether the owner, or an earlier import, settled a question about the dates. */
export const settledBy =
  (answers: Answer[], given: GivenAnswer[], reading: Reading) =>
  (question: Asked): boolean =>
    isSettled(question, answers, reading) ||
    (question.reason !== 'missing' &&
      given.some(({ about, reason }) => about === question.about && reason === question.reason));
