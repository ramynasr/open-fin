import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/web/components/ui/button';
import { Skeleton } from '@/web/components/ui/skeleton';
import { GoalBadge } from './goal-text';
import { GoalProgress } from './goals-page';
import { goalsQuery } from './queries';

const mostShown = 4;
const linkLook =
  'rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring';

/** The active goals at a glance, for the overview. It loads what it shows and needs no props. */
export function GoalsCard() {
  const { data, error, refetch } = useQuery(goalsQuery);
  const active = data?.goals.filter(({ status }) => status === 'active') ?? [];
  const more = active.length - mostShown;
  return (
    <section aria-label="Goals" className="space-y-4 rounded-xl border bg-card p-4">
      <h2 className="text-base">
        <Link to="/goals" className={linkLook}>
          Goals
        </Link>
      </h2>
      {data ? (
        active.length > 0 ? (
          <ul className="space-y-4">
            {active.slice(0, mostShown).map((goal) => (
              <li key={goal.id} className="space-y-1.5">
                <GoalProgress goal={goal} label={goal.name} />
                <GoalBadge goal={goal} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">You are not saving for anything right now.</p>
        )
      ) : error ? (
        <div role="alert" className="space-y-2">
          <p>Your goals could not load.</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <Skeleton className="h-20" />
      )}
      {more > 0 && (
        <Link to="/goals" className={linkLook}>
          See {more} more
        </Link>
      )}
    </section>
  );
}
