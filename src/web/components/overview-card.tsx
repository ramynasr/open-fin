import type { UseQueryResult } from '@tanstack/react-query';
import { Link, type LinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { Currency } from '@/shared/money';
import { Money } from './money';
import { ErrorState, LoadingState } from './states';

/** A link in the text of a card. */
export const cardLink =
  'rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring';

interface OverviewCardProps<Data> {
  /** Names the card, as in its entry in the registry. */
  title: string;
  /** The page with the detail, showing the same period. */
  link: LinkProps;
  /** What the figures are of: the dates, and the currency. */
  note?: (data: Data) => ReactNode;
  /** The one request of the card, made with `featureQuery`. */
  query: Pick<UseQueryResult<Data>, 'data' | 'isError' | 'refetch'>;
  isEmpty?: (data: Data) => boolean;
  /** Says what will be here, and how to get there. */
  empty?: ReactNode;
  children: (data: Data) => ReactNode;
}

/** The frame of a card on the overview, with what it shows while it loads, fails or has nothing. */
export function OverviewCard<Data>({
  title,
  link,
  note,
  query: { data, isError, refetch },
  isEmpty,
  empty,
  children,
}: OverviewCardProps<Data>) {
  const hasNothing = data !== undefined && isEmpty?.(data);
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2 className="text-base">
          <Link {...link} className={cardLink}>
            {title}
          </Link>
        </h2>
        {data !== undefined && !hasNothing && note && (
          <span className="text-xs text-muted-foreground">{note(data)}</span>
        )}
      </div>
      {data !== undefined ? (
        hasNothing ? (
          <p className="text-muted-foreground">{empty}</p>
        ) : (
          children(data)
        )
      ) : isError ? (
        <ErrorState title={`${title} could not load`} onRetry={() => void refetch()} />
      ) : (
        <LoadingState label={`Loading ${title}`} />
      )}
    </section>
  );
}

/** The figures in currencies that a card has no room to draw. They are never added to the first. */
export function OtherCurrencies({
  amounts,
}: {
  amounts: readonly { currency: Currency; amount: number }[];
}) {
  if (amounts.length === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Also{' '}
      {amounts.map(({ currency, amount }, index) => (
        <span key={currency}>
          {index > 0 && ', '}
          <Money amount={amount} currency={currency} className="text-foreground" /> in {currency}
        </span>
      ))}
    </p>
  );
}
