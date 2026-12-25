import { and, gte } from 'drizzle-orm';
import { transactions } from '../../../../db/schema/index.ts';
import { addDays } from '../../../../shared/dates.ts';
import { filterToParams } from '../../../../shared/filters.ts';
import { currencies } from '../../../../shared/money.ts';
import { inIds } from '../../../lib/in-ids.ts';
import { type LedgerLine, ledgerLines } from '../../../lib/ledger.ts';
import { defineKind, type Finding, type Look, type NoticeContent } from '../../../lib/notices.ts';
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
  { db, today, settings, since, transactionIds, isDaily }: Look<Fields>,
  { sign, name }: { sign: 1 | -1; name: string },
): LargeFinding[] {
  // On its day, a transaction that was entered ahead of time is looked at once more.
  if (!transactionIds && !isDaily) return [];
  const from = transactionIds ? addDays(today, 1 - settings.days) : today;
  const { id, date, createdAt } = transactions;
  const isNew = new Set(
    db
      .select({ id })
      .from(transactions)
      .where(
        and(
          transactionIds ? inIds(id, transactionIds) : undefined,
          gte(date, from),
          gte(createdAt, since),
        ),
      )
      .all()
      .map((row) => row.id),
  );
  if (isNew.size === 0) return [];

  const minAmount = Math.min(...Object.values(settings.amounts));
  const lines = ledgerLines(db, {
    ...{ scope: 'reports', from, to: today, minAmount },
    transactionIds: [...isNew],
  }).filter(
    (line) =>
      line.kind !== 'transfer' &&
      line.amount * sign > 0 &&
      line.amount * sign >= settings.amounts[line.currency] &&
      isNew.has(line.transactionId),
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

/** One notice for each currency, because each has a threshold of its own to look for. */
const sumUpWith =
  (thing: string) =>
  (rest: Finding[], { settings }: Look<Fields>): NoticeContent[] =>
    currencies.flatMap((currency) => {
      const lines = (rest as LargeFinding[])
        .map(({ line }) => line)
        .filter((line) => line.currency === currency);
      if (lines.length === 0) return [];
      const each = <Key extends 'accountId' | 'kind' | 'date'>(key: Key) => [
        ...new Set(lines.map((line) => line[key]).toSorted()),
      ];
      const dates = each('date');
      const [from, to] = [dates[0] as string, dates.at(-1) as string];
      const amount = settings.amounts[currency];
      const params = filterToParams({
        accountIds: each('accountId'),
        kinds: each('kind'),
        dates: { kind: 'fixed', from, to },
        minAmount: amount,
      });
      const count = lines.length.toLocaleString('en-CA');
      return {
        title: `And ${count} more large ${thing}${lines.length === 1 ? '' : 's'} in ${currency}`,
        text: [
          { amount, currency },
          ' or more, dated ',
          { date: from },
          ...(from === to ? [] : [' to ', { date: to }]),
        ],
        link: `/transactions?${new URLSearchParams(params)}`,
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
  sumUp: sumUpWith('expense'),
});

export const largeDeposit = defineKind({
  id: 'large_deposit',
  name: 'Large deposit',
  summary:
    'A new transaction brings a lot of money in. Transfers between your accounts do not count.',
  tells: 'each',
  fields: fieldsWith(1000_00),
  look: (context) => findLarge(context, { sign: 1, name: 'Large deposit' }),
  sumUp: sumUpWith('deposit'),
});
