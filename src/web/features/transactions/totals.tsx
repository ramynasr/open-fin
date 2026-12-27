import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { useRef } from 'react';
import type { RegisterFilter, TransactionTotals } from '@/shared/transactions';
import { Money } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { useKeptFocus } from '@/web/features/accounts/use-kept-focus';
import { countRows, totalsQuery } from './queries';

const sums = [
  ['In', 'in'],
  ['Out', 'out'],
  ['Net', 'net'],
] as const;

/** What all rows that match add up to, loaded or not. */
export function RegisterTotals({ filter }: { filter: RegisterFilter }) {
  const { data, isPlaceholderData, isError, refetch } = useQuery(totalsQuery(filter));
  const box = useRef<HTMLDivElement>(null);
  // For "Try again", which goes as it is pressed.
  const keepsFocus = useKeptFocus([isError], () => box.current);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the controls of a form
    <div
      ref={box}
      {...keepsFocus}
      role="group"
      tabIndex={-1}
      aria-label="Totals"
      aria-busy={isPlaceholderData || (!data && !isError)}
      className={cn(
        'flex flex-wrap items-baseline justify-between gap-x-8 gap-y-1.5 outline-none',
        isPlaceholderData && 'opacity-60',
      )}
    >
      {data ? (
        <Sums totals={data} />
      ) : (
        <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
          {isError ? 'The totals could not load' : 'Adding up…'}
          {isError && (
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/** How many rows there are, and the sums of each currency. */
export function Sums({ totals: { count, currencies } }: { totals: TransactionTotals }) {
  return (
    <>
      <span className="font-medium">{countRows(count)}</span>
      <ul className="space-y-1">
        {currencies.map((row) => (
          <li key={row.currency} className="flex flex-wrap items-baseline gap-x-5 sm:justify-end">
            {currencies.length > 1 && (
              <span className="text-xs text-muted-foreground">{row.currency}</span>
            )}
            {sums.map(([label, key]) => (
              <span key={key} className={cn(key === 'net' && 'font-semibold')}>
                <span className="mr-0.5 text-xs font-normal text-muted-foreground">{label}</span>{' '}
                <Money amount={row[key]} currency={row.currency} />
              </span>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}
