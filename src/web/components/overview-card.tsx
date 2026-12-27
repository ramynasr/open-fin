import type { UseQueryResult } from '@tanstack/react-query';
import { Link, type LinkProps } from '@tanstack/react-router';
import { cn } from 'cn';
import type { ReactNode } from 'react';
import type { Currency } from '@/shared/money';
import { useIsLate } from '@/web/lib/use-is-late';
import { FailedRefresh } from './figures';
import { Money } from './money';
import { ErrorState, LoadingState } from './states';

/** A link in the text of a card. */
export const cardLink =
  'tap-text rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring';

/** What every card on the overview is given. */
export interface CardProps {
  /** Its title in the registry, for `OverviewCard`. */
  title: string;
}

interface OverviewCardProps<Data> extends CardProps {
  /** The page with the detail, showing the same period. */
  link: LinkProps;
  /** What the figures are of: the dates, and the currency. */
  note?: (data: Data) => ReactNode;
  /** The one request of the card, made with `featureQuery`. */
  query: Pick<UseQueryResult<Data>, 'data' | 'isError' | 'refetch'> &
    Partial<Pick<UseQueryResult<Data>, 'failureCount' | 'error' | 'isFetching'>>;
  isEmpty?: (data: Data) => boolean;
  /** Says what will be here, and how to get there. */
  empty?: ReactNode;
  /**
   * A class for about the height it usually has, such as `min-h-80`. It keeps that while it loads, so
   * that the cards under it do not move far.
   */
  reserve?: string;
  children: (data: Data) => ReactNode;
}

/** The frame of a card on the overview, with what it shows while it loads, fails or has nothing. */
export function OverviewCard<Data>({
  title,
  link,
  note,
  query,
  isEmpty,
  empty,
  reserve,
  children,
}: OverviewCardProps<Data>) {
  const { data, isError, failureCount = 0, refetch } = query;
  const hasNothing = data !== undefined && isEmpty?.(data);
  // It says so after the first failure, and not only when every attempt has failed.
  const hasFailed = isError || failureCount > 0;
  const isLoading = data === undefined && !hasFailed;
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4',
        isLoading && reserve,
      )}
    >
      <FailedRefresh of={[query]} />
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
      ) : isLoading ? (
        <Loading title={title} />
      ) : isError ? (
        <ErrorState
          title={`${title} could not load`}
          error={query.error}
          onRetry={() => void refetch()}
        />
      ) : (
        <ErrorState title={`${title} could not load`} description="Trying again…" />
      )}
    </section>
  );
}

function Loading({ title }: { title: string }) {
  const isLate = useIsLate(true);
  return (
    <>
      <LoadingState label={isLate ? `${title} is taking longer than usual` : `Loading ${title}`} />
      {/* The label above says it to a screen reader. */}
      {isLate && (
        <p aria-hidden className="text-muted-foreground">
          This is taking longer than usual.
        </p>
      )}
    </>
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
