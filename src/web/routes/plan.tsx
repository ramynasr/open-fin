import { createFileRoute } from '@tanstack/react-router';
import { PlanPage } from '@/web/features/plan/plan-page';
import { planSearch } from '@/web/features/plan/plan-search';

export const Route = createFileRoute('/plan')({
  validateSearch: planSearch,
  component: PlanPage,
});
