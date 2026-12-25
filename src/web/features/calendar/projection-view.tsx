import { Link } from '@tanstack/react-router';
import { CalendarClock, TriangleAlert } from 'lucide-react';
import { useMemo, useRef } from 'react';
import type { ExpectedEvent } from '@/shared/calendar';
import { formatMoney } from '@/shared/money';
import type { AccountProjection, CurrencyProjection } from '@/shared/projection';
import type { AccountRef } from '@/shared/reference';
import { LineSeries } from '@/web/components/charts/charts';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { StatCard } from '@/web/components/stat-card';
import { EmptyState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { currencyNames } from '@/web/features/reports/report-search';
import { formatDate } from '@/web/lib/date-text';
import { describeEvent, EventMarks, eventName, type NameOf, type ShownEvent } from './event-text';

interface ProjectionViewProps {
  projection: CurrencyProjection<ExpectedEvent>;
  accounts: ReadonlyMap<string, AccountRef>;
  /** Shows the name of the currency, for when there is another one on the page. */
  isNamed: boolean;
  onOpenDay: (date: string) => void;
}

/** The figures, chart and events of all accounts in one currency. */
export function ProjectionView({ projection, accounts, isNamed, onOpenDay }: ProjectionViewProps) {
  const { currency, opening, closing, lowest, days, events } = projection;
  const nameOf: NameOf = (id) => accounts.get(id)?.name ?? 'Another account';
  const isAllOwed = projection.accounts.every(({ id }) => {
    const kind = accounts.get(id)?.kind;
    return kind !== undefined && kind !== 'cash';
  });
  const last = days.at(-1)?.date ?? lowest.date;
  return (
    <section aria-label={currencyNames[currency]} className="space-y-4">
      {isNamed && <h2 className="text-lg">{currencyNames[currency]}</h2>}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Balance now" value={<Money amount={opening} currency={currency} />} />
        <StatCard
          label={`${isAllOwed ? 'Most owed' : 'Lowest point'}, ${formatDate(lowest.date)}`}
          value={<Money amount={lowest.balance} currency={currency} />}
        />
        <StatCard
          label={`Expected on ${formatDate(last)}`}
          value={<Money amount={closing} currency={currency} />}
        />
      </div>
      <Shortfalls projection={projection} accounts={accounts} nameOf={nameOf} />
      <div className="rounded-xl border bg-card p-4 sm:p-5">
        <BalanceChart projection={projection} onOpenDay={onOpenDay} />
      </div>
      <EventList events={events} currency={currency} nameOf={nameOf} onOpenDay={onOpenDay} />
    </section>
  );
}

function Shortfalls({
  projection: { currency, days, accounts: all },
  accounts,
  nameOf,
}: Pick<ProjectionViewProps, 'projection' | 'accounts'> & { nameOf: NameOf }) {
  const short = all.flatMap(({ id, shortfall }) => (shortfall ? [{ id, ...shortfall }] : []));
  if (short.length === 0) return null;
  const describe = ({ id, date }: Pick<AccountProjection, 'id'> & { date: string }) => {
    const where = accounts.get(id)?.kind === 'credit' ? 'past its credit limit' : 'below zero';
    const isNow = date === days[0]?.date;
    return `${nameOf(id)} ${isNow ? `ends today ${where}` : `goes ${where} on ${formatDate(date)}`}`;
  };
  return (
    <ul aria-label="Accounts that run short" className="space-y-2">
      {short.map((each) => (
        <li
          key={each.id}
          className="flex items-start gap-2.5 rounded-lg border border-destructive/50 px-3 py-2"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>
            {describe(each)}, with a balance of <Money amount={each.balance} currency={currency} />.
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Can take the focus, but not with Tab. Unlike the chart, it does not turn into a table then. */
const chartCaption = { tabIndex: -1, 'data-chart-caption': '' };
export const findChartCaption = (within: ParentNode | null) =>
  within?.querySelector<HTMLElement>('[data-chart-caption]') ?? null;

function BalanceChart({
  projection: { currency, days, events },
  onOpenDay,
}: Pick<ProjectionViewProps, 'projection' | 'onOpenDay'>) {
  const isHidden = useAmountsHidden();
  const periods = useMemo(
    () => days.map(({ date }) => ({ key: date, label: formatDate(date) })),
    [days],
  );
  const busy = useMemo(() => new Set(events.map(({ day }) => day)), [events]);
  const format = (cents: boolean) => (value: number) =>
    isHidden ? hiddenAmount : formatMoney(value, currency, { cents });
  const chart = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLParagraphElement>(null);
  function select({ key }: { key: string }) {
    // The drawing takes no focus from a press, and closing the day has to lead back to somewhere.
    if (!chart.current?.contains(document.activeElement)) {
      caption.current?.focus({ preventScroll: true });
    }
    onOpenDay(key);
  }
  return (
    <div ref={chart} className="space-y-3">
      <LineSeries
        label={`Projected balance in ${currencyNames[currency]}`}
        periods={periods}
        lines={[
          {
            ...{ key: 'balance', label: 'Balance', color: 'blue' },
            values: days.map(({ balance }) => balance),
          },
        ]}
        formatValue={format(true)}
        formatTick={format(false)}
        onSelect={select}
        canSelect={({ key }) => busy.has(key)}
        className="h-64"
      />
      <p ref={caption} {...chartCaption} className="text-xs text-muted-foreground outline-none">
        At the end of each day, from what is known to come. Everyday spending is not in it. A
        transfer that you mark as paid ahead counts in one account until you enter its other side.
        Press a day to see what happens on it.
      </p>
    </div>
  );
}

interface EventListProps {
  events: ShownEvent[];
  currency: CurrencyProjection<ExpectedEvent>['currency'];
  nameOf: NameOf;
  onOpenDay: (date: string) => void;
}

function EventList({ events, currency, nameOf, onOpenDay }: EventListProps) {
  const amountOf = (event: ShownEvent) => (
    <Money amount={event.amount} currency={currency} tone="direction" />
  );
  // No column can be sorted by: each balance follows from the row above.
  const columns: DataColumn<ShownEvent>[] = [
    { id: 'day', header: 'Day', width: 120, cell: ({ day }) => formatDate(day) },
    {
      id: 'what',
      header: 'What',
      cell: (event) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{eventName(event)}</span>
          <EventMarks event={event} isShort />
        </span>
      ),
    },
    { id: 'kind', header: 'Kind', width: 180, cell: (event) => describeEvent(event, nameOf) },
    { id: 'account', header: 'Account', width: 160, cell: ({ accountId }) => nameOf(accountId) },
    { id: 'amount', header: 'Amount', width: 120, numeric: true, cell: amountOf },
    {
      ...{ id: 'balance', header: 'Balance after', width: 130, numeric: true },
      cell: ({ balance }) => <Money amount={balance} currency={currency} />,
    },
  ];
  return (
    <DataTable
      label={`What is known to come in ${currencyNames[currency]}`}
      rows={events}
      columns={columns}
      getRowId={({ id }) => id}
      getRowLabel={eventName}
      onRowActivate={({ day }) => onOpenDay(day)}
      className="max-h-[36rem]"
      empty={
        <EmptyState
          icon={CalendarClock}
          title="Nothing is known to come"
          description="What repeats, and transactions that you enter with a later date, show up here."
          action={
            <Link to="/recurring" className={buttonVariants({ variant: 'outline' })}>
              See what repeats
            </Link>
          }
        />
      }
      renderCard={(event) => (
        <div className="space-y-1">
          <div className="flex justify-between gap-3">
            <span className="min-w-0 truncate">{eventName(event)}</span>
            {amountOf(event)}
          </div>
          <div className="flex justify-between gap-3 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">
              {formatDate(event.day)} · {nameOf(event.accountId)}
            </span>
            <Money amount={event.balance} currency={currency} />
          </div>
          <div className="flex flex-wrap gap-2 empty:hidden">
            <EventMarks event={event} />
          </div>
        </div>
      )}
    />
  );
}
