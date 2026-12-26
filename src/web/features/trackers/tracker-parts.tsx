import { cn } from 'cn';
import { CircleCheck, Info, TrendingUp, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { type Currency, formatMoney } from '@/shared/money';
import type { OtherCurrency, Tracker, TrackerFigures } from '@/shared/trackers';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { ProgressBar } from '@/web/components/progress-bar';
import { Badge } from '@/web/components/ui/badge';
import { describeGone, describeProblem, linesOf } from './words';

/** Amounts as text, for charts and bars, which `Money` cannot be put in. */
export function useMoneyText(currency: Currency) {
  const isHidden = useAmountsHidden();
  return (cents: boolean) => (amount: number) =>
    isHidden ? hiddenAmount : formatMoney(amount, currency, { cents });
}

/** How this month stands against the target, in words as well as in colour. */
export function StateBadge({
  figures,
  target,
}: {
  figures: TrackerFigures;
  target: number | null;
}) {
  const { state, projection } = figures;
  if (state === null || target === null) return null;
  if (state === 'over') {
    return (
      <Badge variant="destructive">
        <TriangleAlert aria-hidden /> Over target
      </Badge>
    );
  }
  const isHeadingOver = projection.amount > target;
  return (
    <Badge variant="outline" className={cn(state === 'near' && 'border-signal')}>
      {state === 'under' ? (
        <CircleCheck aria-hidden className="text-money-in" />
      ) : (
        <TrendingUp aria-hidden />
      )}
      {state === 'under' ? 'On track' : isHeadingOver ? 'Heading over target' : 'Near target'}
    </Badge>
  );
}

/** What is spent this month, against the target when there is one. */
export function MonthSoFar({
  label,
  figures: { spent, state },
  currency,
  target,
}: {
  label: string;
  figures: TrackerFigures;
  currency: Currency;
  target: number | null;
}) {
  const text = useMoneyText(currency);
  if (target === null) {
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 font-medium">{label}</span>
        <Money amount={spent} currency={currency} className="text-lg font-semibold" />
      </div>
    );
  }
  return (
    <ProgressBar
      label={label}
      value={spent}
      target={target}
      formatValue={text(true)}
      // The bar only knows what is spent, and not where the month is heading.
      nearPercent={state === 'near' ? 0 : 100}
    />
  );
}

/** A small figure with its name above it, for a `<dl>`. */
export const Fact = ({
  name,
  note,
  children,
}: {
  name: string;
  note?: string;
  children: ReactNode;
}) => (
  <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{name}</dt>
    <dd className="font-semibold">{children}</dd>
    {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
  </div>
);

const Note = ({ isUrgent = false, children }: { isUrgent?: boolean; children: ReactNode }) => {
  const Icon = isUrgent ? TriangleAlert : Info;
  return (
    <p role="note" className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className={cn('mt-px size-3.5 shrink-0', isUrgent && 'text-destructive')} />
      <span className="min-w-0">{children}</span>
    </p>
  );
};

function OtherCurrencies({ others, when }: { others: OtherCurrency[]; when: string }) {
  if (others.length === 0) return null;
  return (
    <Note>
      Not counted {when}, because nothing is converted:{' '}
      {others.map(({ currency, amount, count }, index) => (
        <span key={currency}>
          {index > 0 && ', '}
          <Money amount={amount} currency={currency} /> in {linesOf(count)}
        </span>
      ))}
      .
    </Note>
  );
}

/** What was deleted, so that there are no figures or they count less. */
export function MissingNotes({ tracker }: { tracker: Tracker }) {
  const { problem } = tracker;
  const gone = describeGone(tracker);
  return (
    <>
      {problem && <Note isUrgent>{describeProblem(problem)}</Note>}
      {gone && <Note isUrgent>{gone}</Note>}
    </>
  );
}

/** What the owner should know: what is missing, and what is not in the figures. */
export function TrackerNotes({
  tracker,
  isDetail = false,
}: {
  tracker: Tracker;
  isDetail?: boolean;
}) {
  const { figures } = tracker;
  return (
    <>
      <MissingNotes tracker={tracker} />
      {figures && <OtherCurrencies others={figures.others.month} when="this month" />}
      {isDetail && figures && (
        <OtherCurrencies others={figures.others.year} when="in the last twelve months" />
      )}
    </>
  );
}
