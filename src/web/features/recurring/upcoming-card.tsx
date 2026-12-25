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

/** What is overdue and what comes next, for the overview. It loads what it shows by itself. */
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
  return (
    <section
      aria-labelledby="upcoming-card"
      className="min-w-0 space-y-2 rounded-xl border bg-card px-4 py-3.5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="upcoming-card" className="text-base">
          Upcoming
        </h2>
        <Link
          to="/recurring"
          className="rounded-sm text-muted-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          See all
        </Link>
      </div>
      {isPending ? (
        <LoadingState label="Loading what is due" />
      ) : !data ? (
        <ErrorState
          title="What is due could not load"
          description={error?.message}
          onRetry={() => void refetch()}
        />
      ) : data.length === 0 ? (
        <p className="text-muted-foreground">Nothing is due in the next {daysAhead} days.</p>
      ) : (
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
      )}
      {more > 0 && <p className="text-xs text-muted-foreground">And {more} more</p>}
    </section>
  );
}
