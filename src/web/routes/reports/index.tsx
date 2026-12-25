import { createFileRoute } from '@tanstack/react-router';
import { reportSearch } from '@/web/features/reports/report-search';
import { ReportsPage } from '@/web/features/reports/reports-page';

export const Route = createFileRoute('/reports/')({
  validateSearch: reportSearch,
  component: ReportsPage,
});
