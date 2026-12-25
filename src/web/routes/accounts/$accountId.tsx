import { createFileRoute } from '@tanstack/react-router';
import { AccountPage } from '@/web/features/accounts/account-page';

export const Route = createFileRoute('/accounts/$accountId')({
  component: function AccountRoute() {
    const { accountId } = Route.useParams();
    return <AccountPage key={accountId} accountId={accountId} />;
  },
});
