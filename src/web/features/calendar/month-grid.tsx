import { cn } from 'cn';
import { type KeyboardEvent, useRef, useState } from 'react';
import type { CalendarDay, CalendarEntry, CalendarMonth } from '@/shared/calendar';
import { formatMonth } from '@/web/lib/date-text';
import { entryName, statuses, statusOf, Totals, useTotalsText } from './entry-text';

const inWords = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
const longDate = inWords({ dateStyle: 'full' });
const longDay = inWords({ weekday: 'long' });
const shortDay = inWords({ weekday: 'short' });

/** How many entries a cell has room for. */
const shownEntries = 3;
/** How far each key moves among the days. */
const steps: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

interface MonthProps {
  data: CalendarMonth;
  onOpenDay: (date: string) => void;
}

/** A month as weeks of days. One Tab stop: the arrow keys move between the days. */
export function MonthGrid({ data: { days, month, today }, onOpenDay }: MonthProps) {
  const grid = useRef<HTMLTableElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const totalsText = useTotalsText();
  const inside = days.filter(({ isOutside }) => !isOutside);
  const isShown = (date: string | null) => days.some((day) => day.date === date);
  const isToday = (date: string) => date === today;
  const active = isShown(chosen)
    ? chosen
    : (inside.find(({ date }) => isToday(date)) ?? inside[0])?.date;

  function handleKeyDown(event: KeyboardEvent, index: number) {
    const day = days[index];
    if (event.altKey || event.ctrlKey || event.metaKey || !day) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenDay(day.date);
      return;
    }
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = days[index + step];
    if (!next) return;
    setChosen(next.date);
    grid.current?.querySelector<HTMLElement>(`[data-date="${next.date}"]`)?.focus();
  }

  const nameOfDay = ({ date, isOutside, entries, totals }: CalendarDay) =>
    [
      longDate.format(new Date(date)),
      isToday(date) && 'today',
      isOutside && `not in ${formatMonth(month)}`,
      ...entries.map((entry) => `${entryName(entry)} (${statuses[statusOf(entry)].label})`),
      entries.length === 0 && 'nothing',
      ...totalsText(totals),
    ]
      .filter(Boolean)
      .join(', ');

  return (
    <table
      ref={grid}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the arrow keys move in it
      role="grid"
      aria-label={formatMonth(month)}
      className="w-full table-fixed border-separate border-spacing-0 overflow-hidden rounded-xl border bg-card"
    >
      <thead>
        <tr>
          {days.slice(0, 7).map(({ date }) => (
            <th
              key={date}
              scope="col"
              abbr={longDay.format(new Date(date))}
              className="border-b px-2 py-1.5 text-left text-xs font-medium text-muted-foreground"
            >
              {shortDay.format(new Date(date))}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: days.length / 7 }, (_, week) => (
          <tr key={days[week * 7]?.date} className="group/week">
            {days.slice(week * 7, week * 7 + 7).map((day, weekday) => (
              <td
                key={day.date}
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a cell of a grid
                role="gridcell"
                data-date={day.date}
                aria-label={nameOfDay(day)}
                aria-current={isToday(day.date) ? 'date' : undefined}
                tabIndex={day.date === active ? 0 : -1}
                onClick={() => onOpenDay(day.date)}
                onFocus={() => setChosen(day.date)}
                onKeyDown={(event) => handleKeyDown(event, week * 7 + weekday)}
                className={cn(
                  'h-28 cursor-pointer border-r border-b p-1.5 align-top text-xs outline-none last:border-r-0 group-last/week:border-b-0 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                  day.isOutside && 'bg-muted/50 text-muted-foreground',
                )}
              >
                <Cell day={day} isToday={isToday(day.date)} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const dayOfMonth = (date: string) => Number(date.slice(8));

function Cell({ day: { date, entries, totals }, isToday }: { day: CalendarDay; isToday: boolean }) {
  const more = entries.length - shownEntries;
  return (
    <div className="flex h-full min-w-0 flex-col gap-1">
      <span
        className={cn(
          'flex h-5 w-fit min-w-5 items-center justify-center rounded-full font-medium tabular-nums',
          isToday && 'bg-primary px-1.5 text-primary-foreground',
        )}
      >
        {dayOfMonth(date)}
      </span>
      {entries.slice(0, shownEntries).map((entry) => (
        <EntryLine key={entry.id} entry={entry} />
      ))}
      {more > 0 && <span className="text-muted-foreground">{more} more</span>}
      <span className="mt-auto pt-1 text-right">
        <Totals totals={totals} />
      </span>
    </div>
  );
}

/** The name of an entry behind the mark for its status. */
function EntryLine({ entry }: { entry: CalendarEntry }) {
  const status = statusOf(entry);
  const { icon: Icon, label, look } = statuses[status];
  return (
    <span className="flex min-w-0 items-center gap-1">
      <Icon aria-hidden className={cn('size-3.5 shrink-0', look ?? 'text-muted-foreground')} />
      <span className="sr-only">{label}:</span>
      <span
        className={cn(
          'truncate',
          status === 'dismissed' && 'text-muted-foreground line-through',
          status === 'entered' && 'text-muted-foreground',
        )}
      >
        {entryName(entry)}
      </span>
    </span>
  );
}

/** The days of a month that have something, one below the other, for a narrow screen. */
export function MonthAgenda({ data: { days, month, today }, onOpenDay }: MonthProps) {
  const busy = days.filter(({ isOutside, entries }) => !isOutside && entries.length > 0);
  if (busy.length === 0) {
    return (
      <p className="rounded-xl border bg-card px-4 py-8 text-center text-muted-foreground">
        Nothing in {formatMonth(month)}.
      </p>
    );
  }
  return (
    <ul aria-label={formatMonth(month)} className="divide-y rounded-xl border bg-card">
      {busy.map(({ date, entries, totals }) => (
        <li key={date} className="relative space-y-1.5 px-3 py-2.5 text-xs">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-sm font-medium">
              <button
                type="button"
                className="text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                onClick={() => onOpenDay(date)}
              >
                {longDate.format(new Date(date))}
                {date === today && ' (today)'}
              </button>
            </h3>
            <span className="shrink-0 text-right">
              <Totals totals={totals} />
            </span>
          </div>
          {entries.slice(0, shownEntries).map((entry) => (
            <EntryLine key={entry.id} entry={entry} />
          ))}
          {entries.length > shownEntries && (
            <span className="text-muted-foreground">{entries.length - shownEntries} more</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What the marks mean. */
export function MonthLegend() {
  return (
    <ul
      aria-label="What the marks mean"
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
    >
      {Object.values(statuses).map(({ label, icon: Icon, look }) => (
        <li key={label} className="flex items-center gap-1.5">
          <Icon aria-hidden className={cn('size-3.5', look)} />
          {label}
        </li>
      ))}
    </ul>
  );
}
