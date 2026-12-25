import { createFileRoute } from '@tanstack/react-router';
import { PrintPage } from '@/web/features/reports/print-page';
import { reportSearch } from '@/web/features/reports/report-search';

export const Route = createFileRoute('/reports/print')({
  validateSearch: reportSearch,
  component: PrintPage,
});
