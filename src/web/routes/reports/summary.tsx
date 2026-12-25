import { createFileRoute } from '@tanstack/react-router';
import { SummaryPage } from '@/web/features/reports/summary-page';
import { summarySearch } from '@/web/features/reports/summary-search';

export const Route = createFileRoute('/reports/summary')({
  validateSearch: summarySearch,
  component: SummaryPage,
});
