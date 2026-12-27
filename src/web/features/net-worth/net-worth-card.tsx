import { useQuery } from '@tanstack/react-query';
import {
  defaultNetWorthRange,
  type NetWorth,
  type NetWorthSection,
  netOf,
} from '@/shared/net-worth';
import { Sparkline } from '@/web/components/charts/sparkline';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { type CardProps, OtherCurrencies, OverviewCard } from '@/web/components/overview-card';
import { currencyNames } from '@/web/features/reports/report-search';
import { formatDate } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { netWorthQueryOptions } from './queries';
import { useNetWorthChange } from './use-net-worth-change';

/** Without the currencies in which no account counts. The server puts the one to draw first. */
const drawn = ({ currencies }: NetWorth) => currencies.filter(({ points }) => points.length > 0);

const noteOf = ({ currency, range, points }: NetWorthSection) =>
  `${points.length > 1 ? `Since ${formatDate(range.from)}` : 'Today'}, ${currency}`;

/** What the other currencies come to today, where there is anything held or owed. */
const othersIn = (sections: NetWorthSection[]) =>
  sections.slice(1).flatMap(({ currency, points }) => {
    const today = points.at(-1);
    return today && (today.assets !== 0 || today.debts !== 0)
      ? [{ currency, amount: netOf(today) }]
      : [];
  });

/** What `/net-worth` shows when it is opened without settings, so the two share one request. */
export function NetWorthCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/net-worth' }}
      note={([first]) => first && noteOf(first)}
      query={useQuery({ ...netWorthQueryOptions(useToday(), defaultNetWorthRange), select: drawn })}
      isEmpty={(sections) => sections.length === 0}
      empty="Your net worth shows here once an account that counts has records."
      reserve="min-h-36"
    >
      {(sections) => (
        <div className="space-y-2">
          {sections[0] && <Leading section={sections[0]} />}
          <OtherCurrencies amounts={othersIn(sections)} />
        </div>
      )}
    </OverviewCard>
  );
}

function Leading({
  section: { currency, range, points, partlySince },
}: {
  section: NetWorthSection;
}) {
  const change = useNetWorthChange(currency, partlySince !== null);
  const nets = points.map(netOf);
  const [first = 0, last = 0] = [nets[0], nets.at(-1)];
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <Money
          amount={last}
          currency={currency}
          className="text-2xl font-semibold font-stretch-[108%]"
        />
        {nets.length > 1 && (
          <div className="h-8 w-28 min-w-12 shrink">
            <Sparkline
              label={`Net worth in ${currencyNames[currency]} since ${formatDate(range.from)}`}
              values={nets}
            />
          </div>
        )}
      </div>
      {nets.length > 1 && <DeltaBadge {...change(last, first, { goodWhen: 'up' })} />}
      {partlySince && (
        <p className="text-xs text-muted-foreground">
          The records are only complete from {formatDate(partlySince)}.
        </p>
      )}
    </div>
  );
}
