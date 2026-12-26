import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { AccountGroup } from '@/shared/accounts';
import { Money } from '@/web/components/money';
import { type CardProps, cardLink, OverviewCard } from '@/web/components/overview-card';
import { kindLabels } from './labels';
import { accountsQuery } from './queries';

/** Accounts of one kind. The page has the others, and the subtotal is of all of them. */
const most = 4;

/** What `/accounts` lists, without closed and hidden accounts. */
export function AccountsCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      reserve="min-h-80"
      link={{ to: '/accounts' }}
      query={useQuery(accountsQuery(false))}
      isEmpty={({ groups }) => groups.length === 0}
      empty="No accounts yet. Add one, and what it holds shows here."
    >
      {({ groups }) => (
        <div className="space-y-4">
          {groups.map((group) => (
            <Group key={group.kind} group={group} />
          ))}
        </div>
      )}
    </OverviewCard>
  );
}

function Group({ group: { kind, accounts, subtotals } }: { group: AccountGroup }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3 font-medium">
        <h3 className="mr-auto text-sm">{kindLabels[kind]}</h3>
        {subtotals.map(({ currency, balance }) => (
          <Money key={currency} amount={balance} currency={currency} />
        ))}
      </div>
      <ul className="space-y-1 text-muted-foreground pointer-coarse:space-y-3">
        {accounts.slice(0, most).map(({ id, name, balance, currency }) => (
          <li key={id} className="flex items-baseline gap-3">
            <Link
              to="/accounts/$accountId"
              params={{ accountId: id }}
              className={`mr-auto min-w-0 truncate ${cardLink}`}
            >
              {name}
            </Link>
            <Money amount={balance} currency={currency} />
          </li>
        ))}
      </ul>
      {accounts.length > most && (
        <p className="text-xs text-muted-foreground">and {accounts.length - most} more</p>
      )}
    </div>
  );
}
