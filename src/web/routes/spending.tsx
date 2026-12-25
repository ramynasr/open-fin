import { createFileRoute } from '@tanstack/react-router';
import { SpendingPage } from '@/web/features/spending/spending-page';
import { spendingSearch } from '@/web/features/spending/spending-search';

export const Route = createFileRoute('/spending')({
  validateSearch: spendingSearch,
  component: SpendingPage,
});
