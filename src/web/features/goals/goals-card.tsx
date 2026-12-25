import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Goal } from '@/shared/goals';
import { type CardProps, cardLink, OverviewCard } from '@/web/components/overview-card';
import { GoalBadge } from './goal-text';
import { GoalProgress } from './goals-page';
import { goalsQuery } from './queries';

const mostShown = 4;
const activeOf = (goals: Goal[]) => goals.filter(({ status }) => status === 'active');

/** The first active goals and how each one stands, for the overview. */
export function GoalsCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/goals' }}
      query={useQuery(goalsQuery)}
      isEmpty={({ goals }) => activeOf(goals).length === 0}
      empty={
        <>
          You are not saving for anything right now.{' '}
          <Link to="/goals" className={cardLink}>
            Add a goal
          </Link>
        </>
      }
      reserve="min-h-96"
    >
      {({ goals }) => {
        const active = activeOf(goals);
        return (
          <>
            <ul className="space-y-4">
              {active.slice(0, mostShown).map((goal) => (
                <li key={goal.id}>
                  <Link
                    to="/goals/$goalId"
                    params={{ goalId: goal.id }}
                    className="block space-y-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <GoalProgress goal={goal} label={goal.name} />
                    <GoalBadge goal={goal} />
                  </Link>
                </li>
              ))}
            </ul>
            {active.length > mostShown && (
              <p>
                <Link to="/goals" className={cardLink}>
                  All {active.length} active goals
                </Link>
              </p>
            )}
          </>
        );
      }}
    </OverviewCard>
  );
}
