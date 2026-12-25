import { useQuery } from '@tanstack/react-query';
import { type NetWorthSection, netOf } from '@/shared/net-worth';
import { Sparkline } from '@/web/components/charts/sparkline';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { currencyNames } from '@/web/features/reports/report-search';
import { useChangeBadge } from '@/web/features/reports/use-change';
import { formatDate } from '@/web/lib/date-text';
import { netWorthQueryOptions } from './queries';

/**
 * The past year's net worth, a line per currency, for a card on the overview. It loads its own figures
 * in one request; the frame, the title and the link to the page belong to what it is put in.
 */
export function NetWorthCard() {
  const { data, isError, refetch } = useQuery(netWorthQueryOptions('1y'));
  if (isError && !data) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        Your net worth could not load.
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!data) return <LoadingState label="Loading your net worth" />;
  const sections = data.currencies.filter(({ points }) => points.length > 0);
  if (sections.length === 0) {
    return (
      <p className="text-muted-foreground">
        Your net worth shows here once an account that counts has records.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {isError && (
        <p role="alert" className="text-xs text-destructive">
          This could not be refreshed, so it may be out of date.
        </p>
      )}
      {sections.map((section) => (
        <CardLine key={section.currency} section={section} />
      ))}
    </div>
  );
}

function CardLine({
  section: { currency, range, points, partlySince },
}: {
  section: NetWorthSection;
}) {
  const change = useChangeBadge(currency, partlySince !== null);
  const since = `since ${formatDate(range.from)}`;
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
            <Sparkline label={`Net worth in ${currencyNames[currency]} ${since}`} values={nets} />
          </div>
        )}
      </div>
      {nets.length > 1 && <DeltaBadge {...change(last, first, { goodWhen: 'up', since })} />}
      {partlySince && (
        <p className="text-xs text-muted-foreground">
          The records are only complete from {formatDate(partlySince)}.
        </p>
      )}
    </div>
  );
}
