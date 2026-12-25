import { createFileRoute } from '@tanstack/react-router';
import { NetWorthPage } from '@/web/features/net-worth/net-worth-page';
import { netWorthSearch } from '@/web/features/net-worth/net-worth-search';

export const Route = createFileRoute('/net-worth')({
  validateSearch: netWorthSearch,
  component: NetWorthPage,
});
