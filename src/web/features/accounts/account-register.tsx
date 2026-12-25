import type { Account } from '@/shared/accounts';
import { AccountTransactions } from '@/web/features/transactions/account-transactions';

/** An account's transactions on its page, across its whole width: a register has many columns. */
export function AccountRegister({ account }: { account: Account }) {
  return (
    <section aria-label="Transactions" className="min-w-0 space-y-3 lg:col-span-2">
      <AccountTransactions accountId={account.id} />
    </section>
  );
}
