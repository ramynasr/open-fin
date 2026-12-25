import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { RecentTransactions } from '@/shared/transactions';
import { Money } from '@/web/components/money';
import { type CardProps, cardLink, OverviewCard } from '@/web/components/overview-card';
import { formatDate } from '@/web/lib/date-text';
import { AmountCell, CategoryCell, PendingMark, payeeText } from './cells';
import { toLookup } from './lookup';
import { countRows, recentQuery, totalsQuery } from './queries';

/** The first rows of the register. */
export function RecentCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      reserve="min-h-80"
      link={{ to: '/transactions' }}
      query={useQuery(recentQuery)}
      isEmpty={({ items }) => items.length === 0}
      empty="No transactions yet. The latest ones show here."
    >
      {(recent) => <Rows recent={recent} />}
    </OverviewCard>
  );
}

function Rows({ recent }: { recent: RecentTransactions }) {
  const lookup = toLookup(recent);
  return (
    <ul className="divide-y">
      {recent.items.map((row) => (
        <li key={row.id} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
          <div className="min-w-0 flex-1">
            <p className="truncate">
              {payeeText(row)} {row.status === 'pending' && <PendingMark />}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {formatDate(row.date)} · <CategoryCell row={row} lookup={lookup} />
            </p>
          </div>
          <AmountCell row={row} />
        </li>
      ))}
    </ul>
  );
}

const toReview = { view: 'review' } as const;

/** The same count as the button "To review" of the register. */
export function ReviewCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      reserve="min-h-48"
      link={{ to: '/transactions', search: toReview as never }}
      query={useQuery(totalsQuery(toReview))}
      isEmpty={({ count }) => count === 0}
      empty="Nothing to review. New transactions wait here for a look and a category."
    >
      {({ count, currencies }) => (
        <>
          <p>
            <span className="block text-2xl font-semibold proportional-nums font-stretch-[108%]">
              {countRows(count)}
            </span>
            not reviewed yet, or without a category
          </p>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {currencies.map((row) => (
              <li key={row.currency}>
                {row.currency}: in{' '}
                <Money amount={row.in} currency={row.currency} className="text-foreground" />, out{' '}
                <Money amount={row.out} currency={row.currency} className="text-foreground" />
              </li>
            ))}
          </ul>
          <p>
            <Link to="/transactions" search={toReview as never} className={cardLink}>
              Go through them
            </Link>
          </p>
        </>
      )}
    </OverviewCard>
  );
}
