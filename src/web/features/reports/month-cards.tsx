import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { formatMoney } from '@/shared/money';
import type { CurrencyReport, Report } from '@/shared/reports';
import { BarSeries, StackedBars } from '@/web/components/charts/charts';
import { Money, useAmountsHidden } from '@/web/components/money';
import { OtherCurrencies, OverviewCard } from '@/web/components/overview-card';
import { reportQueryOptions } from './queries';
import { periodLabel, readSearch, reportSearch } from './report-search';

type Side = 'income' | 'spending' | 'amount';

/**
 * Income and spending of the last twelve months, as `/reports?type=net` shows them. The three cards
 * share this one request.
 */
function useMonths() {
  const { config, filter } = readSearch(reportSearch({ type: 'net' }));
  return useQuery(reportQueryOptions(config, filter));
}

const noteOf = ({ periods, currencies }: Report) =>
  `${periodLabel(periods[0] ?? '')} to today, ${currencies[0]?.currency}`;

const othersIn = ({ currencies }: Report, side: Side) =>
  currencies
    .slice(1)
    .flatMap(({ currency, total }) =>
      total[side] === 0 ? [] : [{ currency, amount: total[side] }],
    );

/** How the axis and the figures of a chart in one currency are written. */
function useChartFormat({ currency }: Pick<CurrencyReport, 'currency'>) {
  const isHidden = useAmountsHidden();
  return {
    formatValue: (amount: number) => (isHidden ? '••••' : formatMoney(amount, currency)),
    formatTick: (amount: number) =>
      isHidden ? '••' : formatMoney(amount, currency, { cents: false }),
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

interface SideCardProps {
  side: 'income' | 'spending';
  title: string;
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
      note={noteOf}
      query={useMonths()}
      isEmpty={({ currencies }) => currencies.every(({ total }) => total[side] === 0)}
      empty={empty}
    >
      {(report) => {
        const [section] = report.currencies;
        return section && <OneSide report={report} section={section} side={side} />;
      }}
    </OverviewCard>
  );
}

export const SpendingByMonthCard = () => (
  <SideCard
    side="spending"
    title="Spending by month"
    empty="Nothing spent in the last 12 months."
  />
);
export const IncomeByMonthCard = () => (
  <SideCard side="income" title="Income by month" empty="No income in the last 12 months." />
);

export function CashFlowCard() {
  return (
    <OverviewCard
      title="Cash flow"
      link={{ to: '/reports', search: { type: 'net' } as never }}
      note={noteOf}
      query={useMonths()}
      isEmpty={({ currencies }) => currencies.length === 0}
      empty="Nothing came in or went out in the last 12 months."
    >
      {(report) => {
        const [section] = report.currencies;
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
