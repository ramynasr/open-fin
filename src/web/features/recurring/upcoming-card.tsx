import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { addDays, today as currentDay } from '@/shared/dates';
import { Money } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { formatDate } from '@/web/lib/date-text';
import { occurrencesQuery } from './queries';
import { describeDistance } from './schedule-text';

const daysAhead = 14;
const shownAtOnce = 6;

/** What is overdue and what comes next, for the overview, which gives it a title and a frame. */
export function UpcomingCard() {
  const today = currentDay();
  const {
    data: answer,
    error,
    isPending,
    refetch,
  } = useQuery(occurrencesQuery({ status: 'open', to: addDays(today, daysAhead) }));
  const data = answer?.occurrences;
  const more = (data?.length ?? 0) - shownAtOnce;
  if (isPending) return <LoadingState label="Loading what is due" />;
  if (!data) {
    return (
      <ErrorState
        title="What is due could not load"
        description={error?.message}
        onRetry={() => void refetch()}
      />
    );
  }
  if (data.length === 0) {
    return <p className="text-muted-foreground">Nothing is due in the next {daysAhead} days.</p>;
  }
  return (
    <>
      <ul className="divide-y">
        {data.slice(0, shownAtOnce).map((each) => (
          <li key={each.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              <Link
                to="/recurring/$seriesId"
                params={{ seriesId: each.seriesId }}
                className="block truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {each.name}
              </Link>
              <span className="block text-xs text-muted-foreground">
                {formatDate(each.dueDate)},{' '}
                <span className={each.overdue ? 'text-destructive' : undefined}>
                  {describeDistance(each.dueDate, today)}
                </span>
              </span>
            </span>
            <Money amount={each.amount} currency={each.currency} tone="direction" />
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-xs text-muted-foreground">And {more} more</p>}
    </>
  );
}
