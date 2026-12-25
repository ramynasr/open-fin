import { createFileRoute } from '@tanstack/react-router';
import { filterSearch } from '@/shared/filters';
import { registerViews, sortKeys, sortOrders } from '@/shared/transactions';
import { TransactionsPage } from '@/web/features/transactions/transactions-page';
import { ownSearch } from '@/web/lib/search-params';

const ownParams = ownSearch({ view: registerViews, sort: sortKeys, order: sortOrders });

export const Route = createFileRoute('/transactions')({
  validateSearch: (search) => ({ ...filterSearch(search), ...ownParams(search) }),
  component: TransactionsPage,
});
