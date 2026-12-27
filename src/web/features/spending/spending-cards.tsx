import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { daysInRange } from '@/shared/dates';
import { none } from '@/shared/filters';
import type { Spending, SpendingGroup } from '@/shared/spending';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import {
  type CardProps,
  cardLink,
  OtherCurrencies,
  OverviewCard,
} from '@/web/components/overview-card';
import { detailLink } from '@/web/features/reports/detail-search';
import { periodLabel } from '@/web/features/reports/report-search';
import { shareText } from '@/web/features/reports/report-table';
import { useChange } from '@/web/features/reports/use-change';
import { neutralColor, seriesColor } from '@/web/lib/chart-colors';
import { formatDate } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { spendingQueryOptions } from './queries';
import { RunningChart } from './running-chart';
import {
  compareLabel,
  groupTarget,
  missingText,
  openFigure,
  readRequest,
  readSearch,
  spanLabel,
  spendingSearch,
  withoutIncomeAlone,
} from './spending-search';

const shownCategories = 5;

/** What `/spending` shows when it is opened without settings, so the two cards share one request. */
const noSettings = spendingSearch({});
function useThisMonth() {
  const { request, filter } = readRequest(noSettings);
  return useQuery({
    ...spendingQueryOptions(useToday(), request, filter),
    select: withoutIncomeAlone,
  });
}

/** Leaves out those that only the period compared with has. */
const spentIn = (groups: SpendingGroup[] = []) => groups.filter(({ count }) => count > 0);

/** Amounts of the other currencies in which there was any spending in the period. */
const othersIn = ({ current }: Spending) =>
  current.currencies
    .slice(1)
    .flatMap(({ currency, total }) =>
      total.count > 0 ? [{ currency, amount: total.amount }] : [],
    );

const noteOf = ({ current, period, range }: Spending) =>
  `${spanLabel(period, range)}, ${current.currencies[0]?.currency}`;

export function SpendingMonthCard({ title }: CardProps) {
  const spending = useThisMonth();
  return (
    <OverviewCard
      title={title}
      reserve="min-h-100 sm:min-h-72"
      link={{ to: '/spending' }}
      note={noteOf}
      query={spending}
      isEmpty={({ current }) => current.currencies.length === 0}
      empty="Nothing spent yet. What you spend shows here as it adds up."
    >
      {(data) => <MonthSoFar spending={data} />}
    </OverviewCard>
  );
}

function MonthSoFar({ spending }: { spending: Spending }) {
  const navigate = useNavigate();
  const { period, current, comparison, range } = spending;
  const [section] = current.currencies;
  const { spans, partlySince } = comparison;
  const change = useChange(section?.currency ?? 'CAD', partlySince !== null, { marksNew: true });
  if (!section) return null;
  const { currency, total, compared } = section;
  const [before] = spans;
  // A month that ends earlier is compared whole, which "by this day" would hide.
  const isShorter = before && daysInRange(before) < daysInRange(range);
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
              <Money amount={compared} currency={currency} className="text-foreground" />{' '}
              {isShorter
                ? `in all of ${periodLabel(before.period)}, which has ${daysInRange(before)} days`
                : `by this day in ${periodLabel(before.period)}`}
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

export function TopCategoriesCard({ title }: CardProps) {
  const spending = useThisMonth();
  return (
    <OverviewCard
      title={title}
      reserve="min-h-72"
      link={{ to: '/spending' }}
      note={noteOf}
      query={spending}
      isEmpty={({ current }) => spentIn(current.currencies[0]?.groups).length === 0}
      empty="Nothing spent this month yet. The categories you spend most in show here."
    >
      {(data) => <TopCategories spending={data} />}
    </OverviewCard>
  );
}

function TopCategories({ spending }: { spending: Spending }) {
  const [section] = spending.current.currencies;
  if (!section) return null;
  const { currency, groups } = section;
  const state = readSearch(noSettings, spending.today);
  const shown = spentIn(groups);
  // Without the groups that more came back for, which would make the bars of the others too long.
  const whole = shown.reduce((sum, { amount }) => sum + Math.max(amount, 0), 0);
  return (
    <>
      <ul className="space-y-3">
        {shown.slice(0, shownCategories).map(({ key, name, amount, share, colour }) => (
          <li key={key} className="space-y-1">
            <div className="flex items-baseline gap-2">
              <Link
                {...detailLink(groupTarget(state, key, spending.today))}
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
                  width: `${whole > 0 ? (Math.max(amount, 0) / whole) * 100 : 0}%`,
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
