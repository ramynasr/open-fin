import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type UpcomingOccurrence, upcomingDays } from '@/shared/recurring';
import { Money } from '@/web/components/money';
import { type CardProps, cardLink, OverviewCard } from '@/web/components/overview-card';
import { Badge } from '@/web/components/ui/badge';
import { formatDate } from '@/web/lib/date-text';
import { upcomingQuery } from './queries';
import { describeDistance } from './schedule-text';

/** What is overdue and what comes next. */
export function UpcomingCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      reserve="min-h-96"
      link={{ to: '/recurring' }}
      note={() => `Overdue, and the next ${upcomingDays} days`}
      query={useQuery(upcomingQuery)}
      isEmpty={({ count }) => count === 0}
      empty={`Nothing is overdue or due in the next ${upcomingDays} days. Bills, income and transfers that repeat show here.`}
    >
      {({ today, count, first }) => (
        <>
          <ul className="divide-y">
            {first.map((each) => (
              <Row key={each.id} due={each} today={today} />
            ))}
          </ul>
          {count > first.length && (
            <p>
              <Link to="/recurring" className={cardLink}>
                and {count - first.length} more
              </Link>
            </p>
          )}
        </>
      )}
    </OverviewCard>
  );
}

function Row({ due, today }: { due: UpcomingOccurrence; today: string }) {
  const { seriesId, name, dueDate, amount, currency, overdue, isEstimate } = due;
  return (
    <li className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="flex">
          <Link
            to="/recurring/$seriesId"
            params={{ seriesId }}
            className={`min-w-0 truncate ${cardLink}`}
          >
            {name}
          </Link>
        </p>
        <p className="text-xs text-muted-foreground">
          {formatDate(dueDate)},{' '}
          <span className={overdue ? 'text-destructive' : undefined}>
            {describeDistance(dueDate, today)}
          </span>
        </p>
      </div>
      <div className="flex flex-col items-end gap-1">
        <Money amount={amount} currency={currency} tone="direction" />
        {isEstimate && <Badge variant="outline">Estimate</Badge>}
      </div>
    </li>
  );
}
