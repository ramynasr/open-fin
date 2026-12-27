import { createFileRoute } from '@tanstack/react-router';
import { registerSearch } from '@/web/features/transactions/register-search';
import { TransactionsPage } from '@/web/features/transactions/transactions-page';

export const Route = createFileRoute('/transactions')({
  validateSearch: registerSearch,
  component: TransactionsPage,
});
