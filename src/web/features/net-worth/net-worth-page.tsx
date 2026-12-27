import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { Scale } from 'lucide-react';
import type { ReactNode } from 'react';
import { type NetWorthSection, netOf, netWorthRanges } from '@/shared/net-worth';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { findPage, useKeptFocus } from '@/web/features/accounts/use-kept-focus';
import { Setting } from '@/web/features/reports/report-controls';
import { currencyNames } from '@/web/features/reports/report-search';
import { formatDate } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { NetWorthChart } from './net-worth-chart';
import {
  type ChartMode,
  chartModes,
  modeLabels,
  rangeLabels,
  readSearch,
  toSearch,
} from './net-worth-search';
import { NetWorthTable } from './net-worth-table';
import { netWorthQueryOptions } from './queries';
import { useNetWorthChange } from './use-net-worth-change';

export function NetWorthPage() {
  const state = readSearch(useSearch({ from: '/net-worth' }));
  const navigate = useNavigate();
  const { data, isError, isPlaceholderData, refetch } = useQuery({
    ...netWorthQueryOptions(useToday(), state.range),
    placeholderData: keepPreviousData,
  });
  // For the button that goes once the figures are here again.
  const keepsFocus = useKeptFocus([isError], findPage);
  const set = (change: Partial<typeof state>) =>
    void navigate({
      to: '/net-worth',
      search: toSearch({ ...state, ...change }),
      resetScroll: false,
    });

  return (
    <PageShell
      title="Net worth"
      description="What your cash accounts hold, less what you owe on cards and loans."
    >
      <section
        aria-label="Net worth settings"
        className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3 *:min-w-0"
      >
        <Setting label="Range">
          <SegmentedControl
            label="Range"
            options={netWorthRanges.map((value) => ({
              value,
              label: rangeLabels[value].label,
              content: rangeLabels[value].short,
            }))}
            value={state.range}
            onChange={(range) => set({ range })}
          />
        </Setting>
        <Setting label="Chart">
          <SegmentedControl
            label="Chart"
            options={chartModes.map((value) => ({ value, label: modeLabels[value] }))}
            value={state.chart}
            onChange={(chart) => set({ chart })}
          />
        </Setting>
      </section>
      {isError && data && (
        <div
          role="alert"
          {...keepsFocus}
          className="mb-4 flex flex-wrap items-center gap-3 text-destructive"
        >
          These figures could not be refreshed, so they may be out of date.
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      )}
      {data ? (
        <div
          // What is still shown belongs to the range from before.
          inert={isPlaceholderData}
          aria-busy={isPlaceholderData}
          className={cn('space-y-10', isPlaceholderData && 'opacity-60')}
        >
          {data.currencies.map((section) => (
            <CurrencySection
              key={section.currency}
              section={section}
              mode={state.chart}
              asked={data.asked}
            />
          ))}
          {data.currencies.length === 0 && (
            <EmptyState
              icon={Scale}
              title="No accounts yet"
              description="Net worth is what your accounts hold less what they owe. Add the first one to see it."
              action={
                <Link to="/accounts" className={buttonVariants()}>
                  Go to your accounts
                </Link>
              }
            />
          )}
        </div>
      ) : isError ? (
        <ErrorState title="Your net worth could not load" onRetry={() => void refetch()} />
      ) : (
        <LoadingState label="Loading your net worth" />
      )}
    </PageShell>
  );
}

interface SectionProps {
  section: NetWorthSection;
  mode: ChartMode;
  asked: string | null;
}

/** Everything about one currency. Two are never added together. */
function CurrencySection({ section, mode, asked }: SectionProps) {
  const { currency, points, accounts } = section;
  return (
    <section aria-label={currencyNames[currency]} className="space-y-4">
      <h2 className="text-lg">{currencyNames[currency]}</h2>
      {points.length > 0 ? (
        <div className="space-y-5 rounded-xl border bg-card p-4 sm:p-5">
          <Figures section={section} />
          <NetWorthChart section={section} mode={mode} />
          <Notes section={section} asked={asked} />
        </div>
      ) : (
        <EmptyState
          icon={Scale}
          title="Nothing to add up"
          description={
            accounts.length === 0
              ? 'These accounts were all closed before this range begins. A longer one has them.'
              : accounts.some(({ counted }) => counted)
                ? 'The accounts that count have no records in this range.'
                : 'None of these accounts counts. Turn one on below.'
          }
        />
      )}
      {accounts.length > 0 && <NetWorthTable section={section} />}
    </section>
  );
}

/** The net as the sum it is: what is held, less what is owed. */
function Figures({
  section: { currency, range, points, partlySince },
}: {
  section: NetWorthSection;
}) {
  const change = useNetWorthChange(currency, partlySince !== null);
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return null;
  const since = `since ${formatDate(range.from)}`;
  const isOneDay = first === last;
  const money = (amount: number) => <Money amount={amount} currency={currency} />;
  return (
    <dl className="grid grid-cols-2 items-end gap-x-4 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-5">
      <Figure
        label={`Net worth today, ${currency}`}
        className="col-span-2 sm:mr-auto"
        value={
          <span className="text-3xl font-semibold font-stretch-[108%]">{money(netOf(last))}</span>
        }
      >
        {!isOneDay && (
          <DeltaBadge {...change(netOf(last), netOf(first), { goodWhen: 'up', since })} />
        )}
      </Figure>
      <Figure label="Assets" value={<span className="text-lg">{money(last.assets)}</span>}>
        {!isOneDay && <DeltaBadge {...change(last.assets, first.assets, { goodWhen: 'up' })} />}
      </Figure>
      <Figure label="Debts" value={<span className="text-lg">{money(last.debts)}</span>}>
        {!isOneDay && <DeltaBadge {...change(last.debts, first.debts, { goodWhen: 'down' })} />}
      </Figure>
    </dl>
  );
}

function Figure({
  label,
  value,
  className,
  children,
}: {
  label: string;
  value: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd>
        <span className="block">{value}</span>
        {children}
      </dd>
    </div>
  );
}

const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** What the figures leave open: where the records begin, for all accounts and for some. */
function Notes({ section: { range, accounts, partlySince }, asked }: Omit<SectionProps, 'mode'>) {
  if (!partlySince) return null;
  const counted = accounts.filter(({ counted }) => counted);
  const begins = counted.flatMap(({ start, since }) => (start !== null && since ? [since] : []));
  const late = counted.filter(({ beginsLate }) => beginsLate);
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {asked && asked < range.from && (
        <p>
          Records begin on {formatDate(begins.sort()[0] ?? partlySince)}, so this covers less than
          you asked for.
        </p>
      )}
      {late.length > 0 && (
        <p>
          Records that begin during this range:{' '}
          {listOf.format(late.map(({ name, since }) => `${name} on ${formatDate(since ?? '')}`))}.
          From that day the whole balance is part of the change.
        </p>
      )}
      <p>Without records of the whole range there are no percentages.</p>
    </div>
  );
}
