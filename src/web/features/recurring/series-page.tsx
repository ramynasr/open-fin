import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { ArrowLeft, CalendarX, SearchX, TriangleAlert } from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';
import type { Occurrence, Series } from '@/shared/recurring';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { focusPage, useKeptFocus } from '../accounts/use-kept-focus';
import { categoryText } from '../reports/lines-panel';
import { useRecurringDialogs } from './dialogs';
import { kindLabels, matchLabels } from './labels';
import { OccurrenceTable } from './occurrence-table';
import { occurrencesQuery, seriesQuery } from './queries';
import { SeriesMenu } from './row-menu';
import { describeSeries, seriesDate } from './schedule-text';

const sectionLabels = {
  overdue: 'Overdue',
  open: 'Coming up',
  paid: 'Paid',
  dismissed: 'Dismissed',
};
type SectionKey = keyof typeof sectionLabels;
const sectionOrder = Object.keys(sectionLabels) as SectionKey[];
const keyOf = ({ overdue, status }: Occurrence): SectionKey => (overdue ? 'overdue' : status);

const problems: Record<NonNullable<Series['problem']>, string> = {
  no_payee:
    'Its payee was deleted, so no transaction is linked to it by itself. Edit the series to choose another one.',
  account_closed:
    'An account it uses is closed, so nothing is due any more. Open the account again, or edit the series to choose another one.',
  schedule_unreadable:
    'What is stored about its schedule cannot be read, so it gets no more dates. Edit the series to enter the schedule again.',
};

/** One series: what it is, and all of its dates. */
export function SeriesPage({ seriesId }: { seriesId: string }) {
  const list = useQuery(seriesQuery);
  const occurrences = useQuery(occurrencesQuery({ seriesId }));
  // The list can be older than its deletion elsewhere.
  const isGone = occurrences.error instanceof ApiError && occurrences.error.status === 404;
  const series = isGone ? undefined : list.data?.series.find(({ id }) => id === seriesId);
  const currentDay = useToday();
  const today = list.data?.today ?? currentDay;
  const navigate = useNavigate();
  const router = useRouter();
  const box = useRef<HTMLElement>(null);
  const restingPlace = () => box.current?.querySelector<HTMLElement>('[role=grid]') ?? box.current;
  const { ask, dialogs } = useRecurringDialogs({
    restingPlace,
    async onDeleted() {
      // Whoever went on while it was being deleted stays there.
      if (!router.latestLocation.pathname.endsWith(seriesId)) return;
      await navigate({ to: '/recurring' });
      // The dialog that had the focus is gone with this page.
      focusPage();
    },
  });

  // What comes next first, and of what was the latest first.
  const rows = useMemo(() => {
    const own = (occurrences.data?.occurrences ?? []).filter((each) => each.seriesId === seriesId);
    const groups = Map.groupBy(own, keyOf);
    return sectionOrder.flatMap((key) => {
      const own = groups.get(key) ?? [];
      return key === 'paid' || key === 'dismissed' ? own.toReversed() : own;
    });
  }, [occurrences.data, seriesId]);
  const keepsFocus = useKeptFocus(rows, restingPlace);

  if (!series) {
    return (
      <PageShell title="Recurring">
        {list.isPending ? (
          <LoadingState />
        ) : list.data ? (
          <EmptyState
            icon={SearchX}
            title="No such series"
            description="It may have been deleted."
            action={
              <Link to="/recurring" className={buttonVariants()}>
                See what repeats
              </Link>
            }
          />
        ) : (
          <ErrorState
            title="The series could not load"
            description={list.error?.message}
            onRetry={() => void list.refetch()}
          />
        )}
      </PageShell>
    );
  }

  return (
    <PageShell
      title={series.name}
      description={describeSeries(series)}
      actions={
        <>
          <Link to="/recurring" className={buttonVariants({ variant: 'ghost' })}>
            <ArrowLeft aria-hidden /> All recurring
          </Link>
          <Button variant="outline" onClick={() => ask({ name: 'edit', series })}>
            Edit
          </Button>
          <SeriesMenu series={series} onAsk={ask} />
        </>
      }
    >
      {series.problem && (
        <p
          role="alert"
          className="mb-4 flex items-start gap-2 rounded-xl border border-destructive/50 bg-card px-4 py-3"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          {problems[series.problem]}
        </p>
      )}
      <Facts series={series} />
      <section
        ref={box}
        tabIndex={-1}
        aria-label="Its dates"
        className="outline-none"
        {...keepsFocus}
      >
        <OccurrenceTable
          label="Dates"
          namesSeries={false}
          rows={rows}
          today={today}
          sectionOf={(row) => ({ key: keyOf(row), label: sectionLabels[keyOf(row)] })}
          onAsk={ask}
          // Until its own are here, they are those of the series that was shown before.
          loading={occurrences.isPending || occurrences.isPlaceholderData}
          error={
            occurrences.error &&
            !occurrences.data && (
              <ErrorState
                title="Its dates could not load"
                description={occurrences.error.message}
                onRetry={() => void occurrences.refetch()}
              />
            )
          }
          empty={
            <EmptyState
              icon={CalendarX}
              title="No dates"
              description="Nothing falls due in the next 13 months, and nothing was paid."
            />
          }
        />
      </section>
      {dialogs}
    </PageShell>
  );
}

function Facts({ series }: { series: Series }) {
  const accounts = useReference().data?.accounts;
  const categories = useReference().data?.categories;
  const categoryNames = new Map(categories?.map(({ id, name }) => [id, name]));
  const accountName = (id: string | null) => accounts?.find((each) => each.id === id)?.name;
  const { kind, amount, currency, yearly, next, ended, startDate, endDate } = series;
  const facts: [label: string, value: ReactNode][] = [
    ['Amount', <Money key="amount" amount={amount} currency={currency} tone="direction" />],
    ['Next 12 months', <Money key="year" amount={yearly} currency={currency} />],
    [
      'Next date',
      next ? (
        formatDate(next.dueDate)
      ) : ended ? (
        <Badge key="ended" variant="secondary">
          Ended
        </Badge>
      ) : (
        'None open'
      ),
    ],
    ['Kind', kindLabels[kind][0]],
    ['Payee', series.payeeName ?? 'None'],
    [
      'Account',
      [accountName(series.accountId), accountName(series.toAccountId)].filter(Boolean).join(' to '),
    ],
    ['Category', categoryText(categoryNames, series.categoryId)],
    ['Matches', matchLabels[series.matchMode]],
    ['First date', seriesDate(startDate)],
    [
      'Ends',
      endDate
        ? seriesDate(endDate)
        : series.schedule?.every === 'once'
          ? 'After that date'
          : 'Never',
    ],
  ];
  return (
    <div className="mb-6 space-y-3 rounded-xl border bg-card px-4 py-3.5">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-5">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {series.notes && (
        <p className="break-words whitespace-pre-line text-muted-foreground">{series.notes}</p>
      )}
    </div>
  );
}
