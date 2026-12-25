import { createFileRoute } from '@tanstack/react-router';
import { GoalPage } from '@/web/features/goals/goal-page';

export const Route = createFileRoute('/goals/$goalId')({
  component: function GoalRoute() {
    const { goalId } = Route.useParams();
    return <GoalPage key={goalId} goalId={goalId} />;
  },
});
