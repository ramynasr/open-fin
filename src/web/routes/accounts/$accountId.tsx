import { createFileRoute } from '@tanstack/react-router';
import { readDates } from '@/shared/filters';
import { AccountPage } from '@/web/features/accounts/account-page';
import { ownSearch } from '@/web/lib/search-params';

export const Route = createFileRoute('/accounts/$accountId')({
  /** The period of the chart. */
  validateSearch: ownSearch({ range: (text) => readDates(text) !== null }),
  component: function AccountRoute() {
    const { accountId } = Route.useParams();
    return <AccountPage key={accountId} accountId={accountId} />;
  },
});
