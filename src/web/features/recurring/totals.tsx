import { type KindTotals, seriesKinds, totalRanges } from '@/shared/recurring';
import { Money } from '@/web/components/money';
import { formatMonth } from '@/web/lib/date-text';
import { kindLabels } from './labels';

/** What repeats in this month and in a year, by kind. Currencies stay apart. */
export function RecurringTotals({ totals, today }: { totals: KindTotals[]; today: string }) {
  const { month, year } = totalRanges(today);
  const span = `${formatMonth(year.from.slice(0, 7))} to ${formatMonth(year.to.slice(0, 7))}`;
  return (
    <div className="mb-6 grid gap-4 lg:grid-cols-2">
      {totals.map(({ currency, ...sums }) => (
        <div key={currency} className="min-w-0 rounded-xl border bg-card px-4 py-3">
          <table className="w-full">
            <caption className="sr-only">Totals in {currency}</caption>
            <thead className="text-right text-muted-foreground *:*:pb-1.5 *:*:font-normal">
              <tr>
                <th scope="col" className="text-left">
                  {currency}
                </th>
                <th scope="col">{formatMonth(month.from.slice(0, 7))}</th>
                <th scope="col" title={span}>
                  Next 12 months
                </th>
              </tr>
            </thead>
            <tbody>
              {seriesKinds
                .filter((kind) => sums.month[kind] !== 0 || sums.year[kind] !== 0)
                .map((kind) => (
                  <tr key={kind} className="*:py-0.5">
                    <th scope="row" className="text-left font-medium">
                      {kindLabels[kind][1]}
                    </th>
                    {(['month', 'year'] as const).map((range) => (
                      <td key={range} className="text-right">
                        <Money amount={sums[range][kind]} currency={currency} tone="direction" />
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
