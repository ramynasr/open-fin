import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { formatMoney } from '@/shared/money';
import type { CurrencyReport, Report } from '@/shared/reports';
import { BarSeries, StackedBars } from '@/web/components/charts/charts';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { type CardProps, OtherCurrencies, OverviewCard } from '@/web/components/overview-card';
import { useToday } from '@/web/lib/today';
import { reportQueryOptions } from './queries';
import { periodLabel, readRequest, reportSearch } from './report-search';

type Side = 'income' | 'spending' | 'amount';

/**
 * Income and spending of the last twelve months, as `/reports?type=net` shows them. The three cards
 * share this one request.
 */
function useMonths() {
  const { config, filter } = readRequest(reportSearch({ type: 'net' }));
  return useQuery(reportQueryOptions(useToday(), config, filter));
}

const noteOf =
  (side: Side) =>
  ({ periods, leads }: Report) =>
    `${periodLabel(periods[0] ?? '')} to today, ${leads[side]}`;

const sectionOf = ({ currencies, leads }: Report, side: Side) =>
  currencies.find(({ currency }) => currency === leads[side]);

const othersIn = ({ currencies, leads }: Report, side: Side) =>
  currencies.flatMap(({ currency, total }) =>
    currency === leads[side] || total[side] === 0 ? [] : [{ currency, amount: total[side] }],
  );

/** How the axis and the figures of a chart in one currency are written. */
function useChartFormat({ currency }: Pick<CurrencyReport, 'currency'>) {
  const isHidden = useAmountsHidden();
  return {
    formatValue: (amount: number) => (isHidden ? hiddenAmount : formatMoney(amount, currency)),
    formatTick: (amount: number) =>
      isHidden ? hiddenAmount : formatMoney(amount, currency, { cents: false }),
  };
}

const toPeriods = ({ periods }: Report) => periods.map((key) => ({ key, label: periodLabel(key) }));

interface MonthsProps {
  report: Report;
  section: CurrencyReport;
}

function Headline({
  report,
  section,
  side,
  children,
}: MonthsProps & { side: Side; children?: ReactNode }) {
  return (
    <div>
      <p className="text-2xl font-semibold proportional-nums font-stretch-[108%]">
        <Money amount={section.total[side]} currency={section.currency} />
      </p>
      {children}
      <OtherCurrencies amounts={othersIn(report, side)} />
    </div>
  );
}

function OneSide({ report, section, side }: MonthsProps & { side: 'income' | 'spending' }) {
  const format = useChartFormat(section);
  return (
    <>
      <Headline report={report} section={section} side={side} />
      <BarSeries
        {...format}
        label={`${side === 'income' ? 'Income' : 'Spending'} by month, ${section.currency}`}
        heading="Month"
        color={side === 'income' ? 'green' : 'rose'}
        data={toPeriods(report).map((period, index) => ({
          ...period,
          value: section.periods[index]?.[side] ?? null,
        }))}
        className="h-40"
      />
    </>
  );
}

interface SideCardProps extends CardProps {
  side: 'income' | 'spending';
  empty: string;
}

function SideCard({ side, title, empty }: SideCardProps) {
  return (
    <OverviewCard
      title={title}
      link={{
        to: '/reports',
        search: { type: side, view: 'matrix', date: 'recent-12-month' } as never,
      }}
      note={noteOf(side)}
      query={useMonths()}
      isEmpty={({ leads }) => leads[side] === null}
      empty={empty}
      reserve="min-h-72"
    >
      {(report) => {
        const section = sectionOf(report, side);
        return section && <OneSide report={report} section={section} side={side} />;
      }}
    </OverviewCard>
  );
}

export const SpendingByMonthCard = ({ title }: CardProps) => (
  <SideCard side="spending" title={title} empty="Nothing spent in the last 12 months." />
);
export const IncomeByMonthCard = ({ title }: CardProps) => (
  <SideCard side="income" title={title} empty="No income in the last 12 months." />
);

export function CashFlowCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/reports', search: { type: 'net' } as never }}
      note={noteOf('amount')}
      query={useMonths()}
      isEmpty={({ leads }) => leads.amount === null}
      empty="Nothing came in or went out in the last 12 months."
      reserve="min-h-72"
    >
      {(report) => {
        const section = sectionOf(report, 'amount');
        return section && <InAndOut report={report} section={section} />;
      }}
    </OverviewCard>
  );
}

function InAndOut({ report, section }: MonthsProps) {
  const format = useChartFormat(section);
  const { currency, total } = section;
  const bars = (key: 'income' | 'spending', label: string, color: 'green' | 'rose') => ({
    key,
    label,
    color,
    values: section.periods.map((figure) => figure[key]),
  });
  return (
    <>
      <Headline report={report} section={section} side="amount">
        <p className="text-xs text-muted-foreground">
          In <Money amount={total.income} currency={currency} className="text-foreground" />, out{' '}
          <Money amount={total.spending} currency={currency} className="text-foreground" />
        </p>
      </Headline>
      <StackedBars
        {...format}
        label={`Income and spending by month, ${currency}`}
        periods={toPeriods(report)}
        groups={[bars('income', 'Income', 'green'), bars('spending', 'Spending', 'rose')]}
        layout="grouped"
        className="h-32"
      />
    </>
  );
}
