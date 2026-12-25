import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import type { Filter } from '@/shared/filters';
import type { TransactionTotals } from '@/shared/transactions';
import { Money } from '@/web/components/money';
import { totalsQuery } from './queries';

const sums = [
  ['In', 'in'],
  ['Out', 'out'],
  ['Net', 'net'],
] as const;

/** What all rows that match add up to, loaded or not. */
export function RegisterTotals({ filter }: { filter: Filter }) {
  const { data, isPlaceholderData, isError } = useQuery(totalsQuery(filter));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the controls of a form
    <div
      role="group"
      aria-label="Totals"
      aria-busy={!data || isPlaceholderData}
      className={cn(
        'flex flex-wrap items-baseline justify-between gap-x-8 gap-y-1.5',
        isPlaceholderData && 'opacity-60',
      )}
    >
      {data ? (
        <Sums totals={data} />
      ) : (
        <span className="text-muted-foreground">
          {isError ? 'The totals could not load' : 'Adding up…'}
        </span>
      )}
    </div>
  );
}

function Sums({ totals: { count, currencies } }: { totals: TransactionTotals }) {
  return (
    <>
      <span className="font-medium">
        {count.toLocaleString('en-CA')} {count === 1 ? 'transaction' : 'transactions'}
      </span>
      <ul className="space-y-1">
        {currencies.map((row) => (
          <li key={row.currency} className="flex flex-wrap items-baseline gap-x-5 sm:justify-end">
            {currencies.length > 1 && (
              <span className="text-xs text-muted-foreground">{row.currency}</span>
            )}
            {sums.map(([label, key]) => (
              <span key={key} className={cn(key === 'net' && 'font-semibold')}>
                <span className="mr-1.5 text-xs font-normal text-muted-foreground">{label}</span>
                <Money amount={row[key]} currency={row.currency} />
              </span>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}
