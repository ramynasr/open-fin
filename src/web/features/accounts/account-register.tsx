import { Link } from '@tanstack/react-router';
import { ArrowRight } from 'lucide-react';
import type { Account } from '@/shared/accounts';
import { buttonVariants } from '@/web/components/ui/button';

/**
 * The place for an account's transactions on its page. The register feature (F06) replaces what is
 * inside with the register itself; until then it links to the register filtered to the account.
 */
export function AccountRegister({ account }: { account: Account }) {
  const count = account.transactionCount;
  return (
    <section aria-label="Transactions" className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="text-base">Transactions</h2>
      <p className="text-muted-foreground">
        {count === 0
          ? 'Nothing is recorded in this account yet.'
          : `${count.toLocaleString()} recorded in this account.`}
      </p>
      <Link
        to="/transactions"
        search={{ account: account.id }}
        aria-label={`See all transactions in ${account.name}`}
        className={buttonVariants({ variant: 'outline' })}
      >
        See all transactions
        <ArrowRight />
      </Link>
    </section>
  );
}
