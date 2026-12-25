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
import { buttonVariants } from '@/web/components/ui/button';
import { Setting } from '@/web/features/reports/report-controls';
import { currencyNames } from '@/web/features/reports/report-search';
import { formatDate } from '@/web/lib/date-text';
import { useChange } from './net-worth-change';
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

export function NetWorthPage() {
  const state = readSearch(useSearch({ from: '/net-worth' }));
  const navigate = useNavigate();
  const { data, isError, isPlaceholderData, refetch } = useQuery({
    ...netWorthQueryOptions(state.range),
    placeholderData: keepPreviousData,
  });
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
            accounts.some(({ counted }) => counted)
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
function Figures({ section: { currency, range, points } }: { section: NetWorthSection }) {
  const change = useChange(currency);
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
function Notes({ section: { range, accounts }, asked }: Omit<SectionProps, 'mode'>) {
  const late = accounts.filter(
    ({ counted, since, end }) => counted && end !== null && since !== null && since > range.from,
  );
  if ((!asked || asked >= range.from) && late.length === 0) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {asked && asked < range.from && (
        <p>Records begin on {formatDate(range.from)}, so this covers less than you asked for.</p>
      )}
      {late.length > 0 && (
        <p>
          The records of{' '}
          {listOf.format(late.map(({ name, since }) => `${name} (${formatDate(since ?? '')})`))}{' '}
          begin later than the others. From that day the whole balance is part of the change.
        </p>
      )}
    </div>
  );
}
