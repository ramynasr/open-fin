import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import type { MonthPlan, PlanAnswer } from '@/shared/plan-api';
import { Money } from '@/web/components/money';
import {
  type CardProps,
  cardLink,
  OtherCurrencies,
  OverviewCard,
} from '@/web/components/overview-card';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useToday } from '@/web/lib/today';
import { planQuery } from './plan-query';

/** Whether anything is planned or known to come. Spending alone makes no plan. */
const isPlanned = ({ income, bills, goals, planned }: MonthPlan) =>
  income.custom !== null ||
  [income.rows, bills.rows, goals.rows, planned.rows, planned.skipped].some(
    ({ length }) => length > 0,
  );

/** What is left to spend this month, as the page of the plan has it, for the overview. */
export function PlanCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/plan' }}
      note={({ month, currencies: [lead] }) => `${formatMonth(month)}, ${lead?.currency}`}
      query={useQuery(planQuery(useToday()))}
      isEmpty={({ currencies }) => !currencies.some(isPlanned)}
      empty={
        <>
          There is no plan yet. It begins with what comes in and goes out regularly:{' '}
          <Link to="/recurring" className={cardLink}>
            add your income and bills
          </Link>
          .
        </>
      }
      reserve="min-h-48"
    >
      {({ currencies: [lead, ...others], missingAfter }) =>
        lead && (
          <>
            <Left plan={lead} />
            <LeftOut plan={lead} missingAfter={missingAfter} />
            <OtherCurrencies
              amounts={others.map(({ currency, available }) => ({ currency, amount: available }))}
            />
          </>
        )
      }
    </OverviewCard>
  );
}

function Left({ plan: { available, currency, days, perDay, income } }: { plan: MonthPlan }) {
  const isShort = available < 0;
  return (
    <div>
      <p className="text-muted-foreground">
        {isShort ? 'Planned beyond your income' : 'Left to spend'}
      </p>
      <p className="text-3xl font-semibold font-stretch-[108%]">
        <Money
          amount={available}
          currency={currency}
          className={cn(isShort && 'text-destructive')}
        />
      </p>
      <p className="text-muted-foreground">
        {perDay !== null && days !== null && (
          <>
            <Money amount={perDay} currency={currency} className="text-foreground" /> a day for{' '}
            {days === 1 ? 'today, the last day' : `the ${days} days left, with today`}.{' '}
          </>
        )}
        Your income is <Money amount={income.total} currency={currency} />.
      </p>
    </div>
  );
}

/** What the figures leave out, which the page says in more words. */
function LeftOut({
  plan: { earlier },
  missingAfter,
}: Pick<PlanAnswer, 'missingAfter'> & { plan: MonthPlan }) {
  const open = [
    [earlier?.bills.count ?? 0, 'bill'],
    [earlier?.income.count ?? 0, 'payment to you'],
  ] as const;
  const late = open.filter(([count]) => count > 0);
  if (late.length === 0 && !missingAfter) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {late.map(([count, one]) => (
        <p key={one}>
          Not in this: {plural(count, one, one === 'bill' ? 'bills' : 'payments to you')} from
          earlier months, still open.
        </p>
      ))}
      {missingAfter && <p>What repeats is not in this after {formatDate(missingAfter)}.</p>}
    </div>
  );
}
