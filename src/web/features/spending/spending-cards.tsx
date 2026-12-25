import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { today } from '@/shared/dates';
import { none } from '@/shared/filters';
import type { Spending } from '@/shared/spending';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { cardLink, OtherCurrencies, OverviewCard } from '@/web/components/overview-card';
import { detailLink } from '@/web/features/reports/detail-search';
import { periodLabel } from '@/web/features/reports/report-search';
import { shareText } from '@/web/features/reports/report-table';
import { neutralColor, seriesColor } from '@/web/lib/chart-colors';
import { formatDate } from '@/web/lib/date-text';
import { spendingQueryOptions } from './queries';
import { RunningChart } from './running-chart';
import {
  compareLabel,
  groupTarget,
  missingText,
  openFigure,
  readSearch,
  type SpendingState,
  spanLabel,
  spendingSearch,
  withoutIncomeAlone,
} from './spending-search';
import { useChange } from './spending-table';

const shownCategories = 5;

/** What `/spending` shows when it is opened without settings, so the two cards share one request. */
function useThisMonth() {
  const state = readSearch(spendingSearch({}), today());
  const { query, filter } = state;
  const options = spendingQueryOptions(query, filter);
  return { state, query, spending: useQuery({ ...options, select: withoutIncomeAlone }) };
}

/** Amounts of the other currencies in which there was any spending in the period. */
const othersIn = ({ current }: Spending) =>
  current.currencies
    .slice(1)
    .flatMap(({ currency, total }) =>
      total.count > 0 ? [{ currency, amount: total.amount }] : [],
    );

const noteOf = ({ current, range }: Spending, period: string) =>
  `${spanLabel(period, range)}, ${current.currencies[0]?.currency}`;

export function SpendingMonthCard() {
  const { query, spending } = useThisMonth();
  return (
    <OverviewCard
      title="Spending this month"
      link={{ to: '/spending' }}
      note={(data) => noteOf(data, query.period)}
      query={spending}
      isEmpty={({ current }) => current.currencies.length === 0}
      empty="Nothing spent yet. What you spend shows here as it adds up."
    >
      {(data) => <MonthSoFar spending={data} period={query.period} />}
    </OverviewCard>
  );
}

function MonthSoFar({ spending, period }: { spending: Spending; period: string }) {
  const navigate = useNavigate();
  const { current, comparison } = spending;
  const [section] = current.currencies;
  const { spans, partlySince } = comparison;
  const change = useChange(section?.currency ?? 'CAD', partlySince !== null);
  if (!section) return null;
  const { currency, total, compared } = section;
  const [before] = spans;
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="space-y-1">
        <p className="text-2xl font-semibold proportional-nums font-stretch-[108%]">
          <Money amount={total.amount} currency={currency} />
        </p>
        {before && compared !== null ? (
          <>
            <p>
              <DeltaBadge {...change(total.amount, compared)} />
            </p>
            <p className="text-xs text-muted-foreground">
              <Money amount={compared} currency={currency} className="text-foreground" /> by this
              day in {periodLabel(before.period)}
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            {missingText(comparison, 'prior', 'month')}
          </p>
        )}
        {partlySince && (
          <p className="text-xs text-muted-foreground">
            Records begin on {formatDate(partlySince)}, so this covers only part of that month.
          </p>
        )}
        <OtherCurrencies amounts={othersIn(spending)} />
      </div>
      <RunningChart
        label={`Spending so far, day by day, ${currency}`}
        section={section}
        period={period}
        names={{ current: periodLabel(period), compared: compareLabel('prior', 'month') }}
        onSelect={(day) =>
          void navigate({ to: '/spending', search: openFigure({ currency }, day) as never })
        }
      />
    </div>
  );
}

export function TopCategoriesCard() {
  const { state, query, spending } = useThisMonth();
  return (
    <OverviewCard
      title="Top categories"
      link={{ to: '/spending' }}
      note={(data) => noteOf(data, query.period)}
      query={spending}
      isEmpty={({ current }) => !current.currencies.some(({ total }) => total.count > 0)}
      empty="Nothing spent this month yet. The categories you spend most in show here."
    >
      {(data) => <TopCategories spending={data} state={state} />}
    </OverviewCard>
  );
}

function TopCategories({ spending, state }: { spending: Spending; state: SpendingState }) {
  const [section] = spending.current.currencies;
  if (!section) return null;
  const { currency, groups } = section;
  const top = groups.filter(({ count, amount }) => count > 0 && amount > 0);
  return (
    <>
      <ul className="space-y-3">
        {top.slice(0, shownCategories).map(({ key, name, amount, share, colour }) => (
          <li key={key} className="space-y-1">
            <div className="flex items-baseline gap-2">
              <Link
                {...detailLink(groupTarget(state, key, today()))}
                className={`min-w-0 truncate ${cardLink}`}
              >
                {name}
              </Link>
              <span className="ml-auto text-xs text-muted-foreground">{shareText(share)}</span>
              <Money amount={amount} currency={currency} className="font-medium" />
            </div>
            <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${(share ?? 0) / 100}%`,
                  backgroundColor: key === none ? neutralColor : seriesColor(colour ?? key),
                }}
              />
            </div>
          </li>
        ))}
      </ul>
      <OtherCurrencies amounts={othersIn(spending)} />
    </>
  );
}
