import { formatMoney } from '@/shared/money';
import { type NetWorthSection, netOf } from '@/shared/net-worth';
import { LineSeries } from '@/web/components/charts/charts';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import type { ChartMode } from './net-worth-search';

interface NetWorthChartProps {
  section: NetWorthSection;
  mode: ChartMode;
}

/** What one currency added up to at the end of each day drawn. */
export function NetWorthChart({ section: { currency, points }, mode }: NetWorthChartProps) {
  const isHidden = useAmountsHidden();
  const format = (cents: boolean) => (amount: number) =>
    isHidden ? hiddenAmount : formatMoney(amount, currency, { cents });
  return (
    <LineSeries
      label={`${mode === 'net' ? 'Net worth' : 'Assets and debts'} over time, ${currency}`}
      periods={points.map(({ date }) => ({ key: date, label: formatDate(date) }))}
      lines={
        mode === 'net'
          ? [{ key: 'net', label: 'Net worth', color: 'blue', values: points.map(netOf) }]
          : [
              {
                key: 'assets',
                label: 'Assets',
                color: 'teal',
                values: points.map(({ assets }) => assets),
              },
              // Drawn above zero as well, so that the space between the lines is the net.
              {
                key: 'debts',
                label: 'Debts',
                color: 'copper',
                values: points.map(({ debts }) => debts),
              },
            ]
      }
      formatValue={format(true)}
      formatTick={format(false)}
      className="h-64"
    />
  );
}
