import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { CalendarX, Plus, TriangleAlert } from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';
import type { MonthPlan, PlanAnswer } from '@/shared/plan-api';
import { Money } from '@/web/components/money';
import { MonthSwitcher } from '@/web/components/month-switcher';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { currencyNames } from '@/web/features/reports/report-search';
import { ApiError } from '@/web/lib/api';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { useOnePress } from '@/web/lib/use-one-press';
import { usePlanDialogs } from './dialogs';
import { useKeptPlace } from './kept-place';
import { LinesPanel, type Opened } from './lines-panel';
import { planQuery } from './plan-query';
import { noDrill, type PlanSearch, usePlanSearch } from './plan-search';
import { usePlanChange } from './queries';
import {
  BillsSection,
  GoalsSection,
  groupName,
  IncomeSection,
  itemName,
  OtherSection,
  PlannedSection,
  type SectionProps,
} from './sections';
import { Summary, sectionNames } from './summary';

const description = 'What comes in this month, what is spoken for, and what is left.';

export function PlanPage() {
  const search = useSearch({ from: '/plan' });
  const change = usePlanSearch();
  const plan = useQuery(planQuery(useToday(), search.month));
  // Without the names of categories, everything would look uncategorised.
  const reference = useReference();
  const { data, isPlaceholderData } = plan;
  const error = plan.error ?? reference.error;
  // A link can be older than the year that has a plan.
  const isOutOfReach = error instanceof ApiError && error.code === 'out_of_reach';
  if (data && !isOutOfReach && reference.data) {
    return <Plan {...{ data, search, isPlaceholderData }} />;
  }
  function retry() {
    if (plan.isError) void plan.refetch();
    if (reference.isError) void reference.refetch();
  }
  return (
    <PageShell title="Plan" description={description}>
      {isOutOfReach ? (
        <EmptyState
          icon={CalendarX}
          title="There is no plan for that month"
          description={`${error.message}.`}
          action={
            <Button onClick={() => change({ month: undefined, ...noDrill })}>
              Go to this month
            </Button>
          }
        />
      ) : error ? (
        <ErrorState description={error.message} onRetry={retry} />
      ) : (
        <LoadingState label="Loading the plan" />
      )}
    </PageShell>
  );
}

function Plan({
  data,
  search,
  isPlaceholderData,
}: {
  data: PlanAnswer;
  search: PlanSearch;
  isPlaceholderData: boolean;
}) {
  const change = usePlanSearch();
  const { data: reference } = useReference();
  const names = useMemo(
    () => new Map(reference?.categories.map(({ id, name }) => [id, name])),
    [reference],
  );
  const { month, currencies } = data;
  const plan =
    currencies.find(({ currency }) => currency === search.currency) ?? (currencies[0] as MonthPlan);
  const { currency } = plan;

  const add = useRef<HTMLButtonElement>(null);
  const nameOf = itemName(names);
  const { ask, dialogs } = usePlanDialogs({
    ...{ month, currency, nameOf },
    restingPlace: () => add.current,
  });
  const { mutate, isPending } = usePlanChange();
  const { press } = useOnePress();
  const keptPlace = useKeptPlace(data, isPending);

  /** What opened the panel, which a change made in it can take from the page. */
  const opener = useRef<Element | null>(null);
  const openFrom: SectionProps['onOpen'] = (open, key) => {
    opener.current = document.activeElement;
    change({ open, key });
  };
  const sections: SectionProps = {
    ...{ plan, answer: data, names, ask, isBusy: isPending },
    onOpen: openFrom,
    onChange: (what) => press(() => mutate(what)),
  };
  const shownMonth = search.month ?? month;
  return (
    <PageShell
      title="Plan"
      description={description}
      actions={
        <>
          <MonthSwitcher
            value={shownMonth}
            min={data.first}
            max={data.last}
            onChange={(next) => change({ month: next, ...noDrill })}
          />
          <Button ref={add} disabled={isPlaceholderData} onClick={() => ask({ name: 'add' })}>
            <Plus aria-hidden /> Plan spending
          </Button>
        </>
      }
    >
      <div
        // What is still shown belongs to the month from before.
        inert={isPlaceholderData}
        aria-busy={isPlaceholderData}
        {...keptPlace}
        className={cn('space-y-5', isPlaceholderData && 'opacity-60')}
      >
        {currencies.length > 1 && (
          <SegmentedControl
            label="Currency"
            options={currencies.map(({ currency: value }) => ({
              value,
              label: currencyNames[value],
            }))}
            value={currency}
            onChange={(next) => change({ currency: next, ...noDrill })}
          />
        )}
        <Notices data={data} plan={plan} />
        <Summary plan={plan} state={data.state} />
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-5">
            <IncomeSection {...sections} />
            <BillsSection {...sections} />
          </div>
          <div className="min-w-0 space-y-5">
            <PlannedSection {...sections} />
            <OtherSection {...sections} />
            <GoalsSection {...sections} />
          </div>
        </div>
      </div>
      {!isPlaceholderData && (
        <LinesPanel
          opened={openedIn(data, plan, search, names)}
          onClose={() => change(noDrill)}
          finalFocus={() =>
            opener.current instanceof HTMLElement && opener.current.isConnected
              ? opener.current
              : add.current
          }
        />
      )}
      {dialogs}
    </PageShell>
  );
}

/** What the URL opens, with its name. A figure that is gone by now keeps the name of its section. */
function openedIn(
  { month }: PlanAnswer,
  plan: MonthPlan,
  { open, key }: PlanSearch,
  names: ReadonlyMap<string, string>,
): Opened | null {
  if (!open) return null;
  const { currency, planned, other } = plan;
  const drill = { currency, section: open, key };
  const opened = (title: string, register: Opened['register'] = null) => ({
    ...{ month, drill, title, register },
  });
  if (open === 'average') return opened(sectionNames.other);
  if (open === 'planned') {
    const row = planned.rows.find(({ id }) => id === key);
    return opened(row ? itemName(names)(row) : sectionNames.planned, row?.register);
  }
  if (open === 'other') {
    const group = other.groups.find((each) => each.key === key);
    const name = group && groupName(names, group.key);
    return opened(name ?? sectionNames.other, group?.register);
  }
  const { rows, leftOut } = plan[open];
  const row = [...rows, ...leftOut].find((each) => each.key === key);
  return opened(row?.name ?? sectionNames[open]);
}

/** What the figures leave out, or cannot know. */
function Notices({ data, plan }: { data: PlanAnswer; plan: MonthPlan }) {
  const { month, state, records, missingAfter } = data;
  const { earlier, currency } = plan;
  const late = (what: { count: number; amount: number } | undefined, one: string, many: string) =>
    what !== undefined &&
    what.count > 0 && (
      <>
        {plural(what.count, one, many)} from before {formatMonth(month)}, together{' '}
        <Money amount={what.amount} currency={currency} />, {what.count === 1 ? 'is' : 'are'} still
        open. {what.count === 1 ? 'It counts' : 'They count'} in the month{' '}
        {what.count === 1 ? 'it was' : 'they were'} due, and not here.
      </>
    );
  const notices: [string, ReactNode][] = [
    ['bills', late(earlier?.bills, 'bill', 'bills')],
    ['income', late(earlier?.income, 'payment to you', 'payments to you')],
    [
      'records',
      state === 'past' &&
        records.covers === 'none' &&
        'You have no records of this month, so only what you planned shows.',
    ],
    [
      'since',
      state === 'past' &&
        records.covers === 'partly' &&
        records.since &&
        `Your records begin on ${formatDate(records.since)}, so a part of this month is missing.`,
    ],
    [
      'horizon',
      missingAfter &&
        `What repeats is worked out up to ${formatDate(missingAfter)} only, so it is missing after that day. The daily update adds the rest.`,
    ],
  ];
  return notices.map(
    ([key, text]) =>
      text && (
        <p key={key} className="flex items-start gap-2.5 rounded-lg border px-3 py-2">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{text}</span>
        </p>
      ),
  );
}
