import { cn } from 'cn';
import type { MonthPlan, PlanAnswer } from '@/shared/plan-api';
import { Money } from '@/web/components/money';

export const sectionNames = {
  income: 'Income',
  bills: 'Bills',
  goals: 'Goals',
  planned: 'Planned spending',
  other: 'Other spending',
} as const;
export type SectionName = keyof typeof sectionNames;

const fills = {
  bills: 'bg-chart-1',
  goals: 'bg-chart-2',
  planned: 'bg-chart-3',
  other: 'bg-chart-4',
} as const;
const outgoing = Object.keys(fills) as (keyof typeof fills)[];

/** What is left of the income, and the sum that leads there. */
export function Summary({ plan, state }: { plan: MonthPlan; state: PlanAnswer['state'] }) {
  const { currency, income, available, days, perDay } = plan;
  const isShort = available < 0;
  const headline = isShort
    ? state === 'past'
      ? 'More than came in'
      : 'Planned beyond your income'
    : state === 'past'
      ? 'Left over'
      : 'Left to spend';
  const parts = outgoing.map((name) => ({ name, amount: plan[name].total }));
  // As wide as the larger of what comes in and what goes out, so that being short shows as well.
  const size = (amount: number) => Math.max(0, amount);
  const out = parts.reduce((sum, { amount }) => sum + size(amount), 0);
  const whole = Math.max(income.total, out) || 1;
  return (
    <section
      aria-label="What is left"
      className="grid gap-x-10 gap-y-5 rounded-xl border bg-card px-5 py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
    >
      <div className="flex flex-col gap-4">
        <div>
          <h2 className="text-base font-normal text-muted-foreground">{headline}</h2>
          <p className="text-4xl font-semibold font-stretch-[108%]">
            <Money
              amount={available}
              currency={currency}
              className={cn(isShort && 'text-destructive')}
            />
          </p>
          <p className="mt-1 text-muted-foreground">
            {perDay === null || days === null ? (
              'This month is over.'
            ) : (
              <>
                <Money amount={perDay} currency={currency} className="text-foreground" /> a day for{' '}
                {state === 'future'
                  ? `all ${days} days`
                  : days === 1
                    ? 'today, the last day'
                    : `the ${days} days left, with today`}
              </>
            )}
          </p>
        </div>
        {/* The table beside it says the same in figures. */}
        <div aria-hidden className="mt-auto flex h-3 gap-0.5 overflow-hidden rounded-full bg-muted">
          {parts.map(({ name, amount }) => (
            <div
              key={name}
              className={fills[name]}
              style={{ width: `${(size(amount) / whole) * 100}%` }}
            />
          ))}
        </div>
      </div>
      <table className="w-full">
        <caption className="sr-only">How it adds up</caption>
        <tbody>
          <SumRow label={sectionNames.income} amount={income.total} currency={currency} />
          {parts.map(({ name, amount }) => (
            <SumRow
              key={name}
              label={sectionNames[name]}
              fill={fills[name]}
              amount={0 - amount}
              currency={currency}
            />
          ))}
        </tbody>
        <tfoot className="border-t font-semibold">
          <SumRow label="Left" amount={available} currency={currency} />
        </tfoot>
      </table>
    </section>
  );
}

function SumRow({
  label,
  fill,
  amount,
  currency,
}: Pick<MonthPlan, 'currency'> & { label: string; fill?: string; amount: number }) {
  return (
    <tr className="*:py-1">
      <th scope="row" className="text-left font-[inherit]">
        <span
          aria-hidden
          className={cn('mr-2 inline-block size-2.5 rounded-full border', fill, fill && 'border-0')}
        />
        {label}
      </th>
      <td className="text-right">
        <Money amount={amount} currency={currency} />
      </td>
    </tr>
  );
}
