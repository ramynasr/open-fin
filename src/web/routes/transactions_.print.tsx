import { createFileRoute } from '@tanstack/react-router';
import { PrintPage } from '@/web/features/transactions/print-page';
import { registerSearch } from '@/web/features/transactions/register-search';

export const Route = createFileRoute('/transactions_/print')({
  validateSearch: registerSearch,
  component: PrintPage,
});
