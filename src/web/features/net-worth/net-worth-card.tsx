import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Scale } from 'lucide-react';
import { type NetWorthSection, netOf } from '@/shared/net-worth';
import { Sparkline } from '@/web/components/charts/sparkline';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { currencyNames } from '@/web/features/reports/report-search';
import { formatDate } from '@/web/lib/date-text';
import { useChange } from './net-worth-change';
import { netWorthQueryOptions } from './queries';

/**
 * Net worth on one card, a line per currency, over the past year. For the overview: it loads its own
 * figures and takes the width it is given.
 */
export function NetWorthCard() {
  const { data, isError, refetch } = useQuery(netWorthQueryOptions('1y'));
  const sections = data?.currencies.filter(({ points }) => points.length > 0);
  if (isError && !data) {
    return <ErrorState title="Your net worth could not load" onRetry={() => void refetch()} />;
  }
  if (sections?.length === 0) {
    return (
      <EmptyState
        icon={Scale}
        title="No net worth yet"
        description="It shows here once an account that counts has records."
      />
    );
  }
  return (
    <section
      aria-label="Net worth"
      className="relative space-y-3 rounded-xl border bg-card px-4 py-3.5 has-[a:hover]:border-input"
    >
      <h2 className="text-sm font-normal text-muted-foreground">
        <Link
          to="/net-worth"
          className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          Net worth
        </Link>
      </h2>
      {sections ? (
        sections.map((section) => <CardLine key={section.currency} section={section} />)
      ) : (
        <LoadingState label="Loading your net worth" />
      )}
    </section>
  );
}

function CardLine({ section: { currency, range, points } }: { section: NetWorthSection }) {
  const change = useChange(currency);
  const nets = points.map(netOf);
  const [first = 0, last = 0] = [nets[0], nets.at(-1)];
  return (
    <div>
      <div className="text-xs text-muted-foreground">{currencyNames[currency]}</div>
      <div className="flex items-center justify-between gap-4">
        <Money
          amount={last}
          currency={currency}
          className="text-2xl font-semibold font-stretch-[108%]"
        />
        {nets.length > 1 && (
          <div className="h-8 w-28 min-w-12 shrink">
            <Sparkline label={`Net worth in ${currencyNames[currency]}, past year`} values={nets} />
          </div>
        )}
      </div>
      {nets.length > 1 && (
        <DeltaBadge
          {...change(last, first, { goodWhen: 'up', since: `since ${formatDate(range.from)}` })}
        />
      )}
    </div>
  );
}
