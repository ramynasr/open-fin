import { cn } from 'cn';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { CalendarDay, CalendarEntry, CalendarMonth } from '@/shared/calendar';
import { addPeriods, isUsualYear, periodRange } from '@/shared/dates';
import { formatMonth } from '@/web/lib/date-text';
import { countItems, entryName, statuses, statusOf, Totals, useTotalsText } from './entry-text';

const inWords = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
const longDate = inWords({ dateStyle: 'full' });
const longDay = inWords({ weekday: 'long' });
const shortDay = inWords({ weekday: 'short' });

/** How many entries a cell has room for. */
const shownEntries = 3;
/** How far each key moves among the days, from this one of the week. */
const steps: Record<string, (weekday: number) => number> = {
  ArrowLeft: () => -1,
  ArrowRight: () => 1,
  ArrowUp: () => -7,
  ArrowDown: () => 7,
  Home: (weekday) => -weekday,
  End: (weekday) => 6 - weekday,
};
const monthSteps: Record<string, number> = { PageUp: -1, PageDown: 1 };
const keyHelp =
  'The arrow keys move between the days, Home and End to the first and last day of the week, and ' +
  'Page Up and Page Down to the month before and after. Enter opens a day.';

/** The day of a month with the same number as this date, or the last when the month is shorter. */
function sameDayIn(month: string, date: string) {
  const { to } = periodRange(month);
  const same = `${month}-${date.slice(8)}`;
  return same < to ? same : to;
}

interface MonthProps {
  data: CalendarMonth;
  /** `from` is what was pressed. */
  onOpenDay: (date: string, from: Element) => void;
}
interface MonthGridProps extends MonthProps {
  onGoTo: (month: string) => void;
}

/** A month as weeks of days. One Tab stop: the keys in `keyHelp` move between the days. */
export function MonthGrid({ data: { days, month, today }, onOpenDay, onGoTo }: MonthGridProps) {
  const grid = useRef<HTMLTableElement>(null);
  const helpId = useId();
  // Of one month: the next can have the same day at its edge, which is no place to begin.
  const [chosen, setChosen] = useState<{ month: string; date: string } | null>(null);
  const totalsText = useTotalsText();
  const inside = days.filter(({ isOutside }) => !isOutside);
  const isToday = (date: string) => date === today;
  const active =
    chosen?.month === month
      ? chosen.date
      : (inside.find(({ date }) => isToday(date)) ?? inside[0])?.date;
  const focusDay = (date: string) =>
    grid.current?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus();

  /** The day to go to once its month is there. */
  const awaited = useRef<{ month: string; date: string } | null>(null);
  useEffect(() => {
    if (awaited.current?.month !== month) return;
    const { date } = awaited.current;
    awaited.current = null;
    // The days that go take the focus with them. Whoever went elsewhere meanwhile stays there.
    const isFree =
      document.activeElement === document.body || grid.current?.contains(document.activeElement);
    if (isFree) focusDay(date);
  });

  function handleKeyDown(event: KeyboardEvent<HTMLElement>, index: number) {
    const day = days[index];
    if (event.altKey || event.ctrlKey || event.metaKey || !day) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenDay(day.date, event.currentTarget);
      return;
    }
    const months = monthSteps[event.key];
    if (months) {
      event.preventDefault();
      const next = addPeriods(month, months);
      if (!isUsualYear(next)) return;
      awaited.current = { month: next, date: sameDayIn(next, day.date) };
      setChosen(awaited.current);
      onGoTo(next);
      return;
    }
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = days[index + step(index % 7)];
    if (next) focusDay(next.date);
  }

  const nameOfDay = ({ date, isOutside, entries, totals }: CalendarDay) =>
    [
      longDate.format(new Date(date)),
      isToday(date) && 'today',
      isOutside && `not in ${formatMonth(month)}`,
      entries.length === 0 ? 'nothing' : countItems(entries.length),
      ...totalsText(totals),
      ...entries
        .slice(0, shownEntries)
        .map((entry) => `${entryName(entry)} (${statuses[statusOf(entry)].label})`),
      entries.length > shownEntries && `${entries.length - shownEntries} more`,
    ]
      .filter(Boolean)
      .join(', ');

  return (
    <div className="relative overflow-x-auto rounded-xl border bg-card">
      <p id={helpId} className="sr-only">
        {keyHelp}
      </p>
      <table
        ref={grid}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the arrow keys move in it
        role="grid"
        aria-label={formatMonth(month)}
        aria-describedby={helpId}
        // Not `table-fixed`: a column grows when an amount in it is wider than a seventh.
        className="w-full border-separate border-spacing-0"
      >
        <thead>
          <tr>
            {days.slice(0, 7).map(({ date }) => (
              <th
                key={date}
                scope="col"
                abbr={longDay.format(new Date(date))}
                className="w-[calc(100%/7)] border-b px-2 py-1.5 text-left text-xs font-medium text-muted-foreground"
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
                  onClick={({ currentTarget }) => onOpenDay(day.date, currentTarget)}
                  onFocus={() => setChosen({ month, date: day.date })}
                  onKeyDown={(event) => handleKeyDown(event, week * 7 + weekday)}
                  className={cn(
                    'h-28 cursor-pointer border-r border-b px-1 py-1.5 align-top lg:px-1.5 text-xs outline-none last:border-r-0 group-last/week:border-b-0 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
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
    </div>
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
      {/* Seven amounts in the thousands have to fit beside the menu, also on a small tablet. */}
      <span className="mt-auto pt-1 text-right max-lg:tracking-tight">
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
    // Its width does not count, so that a long name is cut and an amount never is.
    <span className="flex min-w-0 items-center gap-1 contain-inline-size">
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
                onClick={({ currentTarget }) => onOpenDay(date, currentTarget)}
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
