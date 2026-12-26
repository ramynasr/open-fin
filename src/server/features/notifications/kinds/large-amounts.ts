import { count } from 'drizzle-orm';
import { addDays } from '../../../../shared/dates.ts';
import { type Filter, filterToParams, toLedgerFilter } from '../../../../shared/filters.ts';
import type { LedgerLine } from '../../../../shared/ledger.ts';
import { currencies } from '../../../../shared/money.ts';
import { matchedTransactions } from '../../../lib/ledger.ts';
import {
  defineKind,
  type Finding,
  type Look,
  type NoticeContent,
  newLines,
} from '../../../lib/notices.ts';
import { accountNames } from '../accounts.ts';

const fieldsWith = (amount: number) =>
  ({
    amounts: {
      type: 'amounts',
      label: 'From this amount',
      default: { CAD: amount, USD: amount },
    },
    days: {
      type: 'number',
      label: 'Dated within the last',
      hint: 'Older ones are history, for example when you import a year of statements.',
      unit: 'days',
      unitOfOne: 'day',
      min: 1,
      max: 60,
      default: 7,
    },
  }) as const;
type Fields = ReturnType<typeof fieldsWith>;

interface LargeFinding extends Finding {
  /** What the link of a sum looks for. */
  line: LedgerLine;
}

/**
 * The transactions with enough money going one way, the largest first. A split has as much as those
 * of its parts that are large by themselves.
 */
function findLarge(
  look: Look<Fields>,
  { sign, name }: { sign: 1 | -1; name: string },
): LargeFinding[] {
  const { db, settings } = look;
  const lines = newLines(look, {
    ...{ scope: 'reports', from: addDays(look.today, 1 - settings.days) },
    minAmount: Math.min(...Object.values(settings.amounts)),
    direction: sign < 0 ? 'out' : 'in',
  }).filter(
    (line) => line.kind !== 'transfer' && line.amount * sign >= settings.amounts[line.currency],
  );
  const byTransaction = Map.groupBy(lines, (line) => line.transactionId);
  const accounts = accountNames(db);
  return [...byTransaction.values()]
    .map((parts) => ({
      line: parts[0] as LedgerLine,
      amount: parts.reduce((sum, { amount }) => sum + amount * sign, 0),
    }))
    .toSorted((a, b) => b.amount - a.amount)
    .map(({ line, amount }) => ({
      subject: line.transactionId,
      title: `${name}: ${line.payeeName ?? line.originalDescription ?? 'no payee'}`,
      text: [
        { amount, currency: line.currency },
        ' on ',
        { date: line.date },
        `, ${accounts.get(line.accountId)}`,
      ],
      link: `/transactions?open=${line.transactionId}`,
      line,
    }));
}

/**
 * One notice for each currency, because each has a threshold of its own to look for. It says how many
 * the register shows behind its link, which are also those that have a notice of their own.
 */
const sumUpWith =
  (thing: string, direction: 'in' | 'out') =>
  (rest: Finding[], { db, settings, today }: Look<Fields>, all: Finding[]): NoticeContent[] =>
    currencies.flatMap((currency) => {
      const linesOf = (findings: Finding[]) =>
        (findings as LargeFinding[])
          .map(({ line }) => line)
          .filter((line) => line.currency === currency);
      if (linesOf(rest).length === 0) return [];
      const lines = linesOf(all);
      const each = <Key extends 'accountId' | 'kind' | 'date'>(key: Key) => [
        ...new Set(lines.map((line) => line[key]).toSorted()),
      ];
      const dates = each('date');
      const [from, to] = [dates[0] as string, dates.at(-1) as string];
      const amount = settings.amounts[currency];
      const filter: Filter = {
        accountIds: each('accountId'),
        kinds: each('kind'),
        dates: { kind: 'fixed', from, to },
        minAmount: amount,
        direction,
        inReports: true,
      };
      const shown = matchedTransactions(db, toLedgerFilter(filter, 'all', today));
      const total = db.select({ count: count() }).from(shown).get()?.count ?? 0;
      return {
        title: `${total.toLocaleString('en-CA')} large ${thing}${total === 1 ? '' : 's'} in ${currency}`,
        text: [
          { amount, currency },
          ' or more, dated ',
          { date: from },
          ...(from === to ? [] : [' to ', { date: to }]),
          '. Not each of them has a notice of its own.',
        ],
        link: `/transactions?${new URLSearchParams(filterToParams(filter))}`,
      };
    });

export const largeExpense = defineKind({
  id: 'large_expense',
  name: 'Large expense',
  summary:
    'A new transaction takes a lot of money out. Transfers between your accounts do not count.',
  tells: 'each',
  fields: fieldsWith(500_00),
  look: (context) => findLarge(context, { sign: -1, name: 'Large expense' }),
  sumUp: sumUpWith('expense', 'out'),
});

export const largeDeposit = defineKind({
  id: 'large_deposit',
  name: 'Large deposit',
  summary:
    'A new transaction brings a lot of money in. Transfers between your accounts do not count.',
  tells: 'each',
  fields: fieldsWith(1000_00),
  look: (context) => findLarge(context, { sign: 1, name: 'Large deposit' }),
  sumUp: sumUpWith('deposit', 'in'),
});
