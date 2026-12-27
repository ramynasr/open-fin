import type { ComponentProps } from 'react';
import { accountIdsText, type CalendarMonth, firstMonth, lastMonth } from '@/shared/calendar';
import { periodOf, periodRange } from '@/shared/dates';
import { MonthSwitcher } from '@/web/components/month-switcher';
import { useWeekStart } from '@/web/components/ui/calendar';
import { formatMonth } from '@/web/lib/date-text';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { Answer, ChosenAccounts, HorizonNote, useAccounts } from './calendar-parts';
import { type CalendarSearch, monthToShow, noDay, type OnChange } from './calendar-search';
import { restProps, useDayOpener } from './day-sheet';
import { Totals } from './entry-text';
import { MonthDayPanel } from './month-day-panel';
import { MonthAgenda, MonthGrid, MonthLegend } from './month-grid';
import { useCalendarMonth, useNamedMonth } from './queries';
import { useDayFocus } from './use-day-focus';

interface MonthTabProps {
  search: CalendarSearch;
  onChange: OnChange;
}

/** What is due and what happened, day by day in a month. */
export function MonthTab({ search: asked, onChange }: MonthTabProps) {
  const search = { ...asked, month: monthToShow(asked, useWeekStart()) };
  const answer = useCalendarMonth(search);
  const thisMonth = answer.data && periodOf(answer.data.today, 'month');
  const month = search.month ?? thisMonth;
  /** This month is without a name in the URL, so that the page turns with it. */
  const goTo = (next: string) =>
    onChange({ month: next === thisMonth ? undefined : next, ...noDay });
  const { area, turn } = useDayFocus(answer, thisMonth, goTo);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <ChosenAccounts search={search} placeholder="All accounts" onChange={onChange} />
        {month && (
          <MonthSwitcher
            value={month}
            onChange={goTo}
            min={firstMonth}
            max={lastMonth}
            thisMonth={thisMonth}
          />
        )}
      </div>
      <div {...area}>
        <Answer answer={answer} label="Loading the calendar" onChange={onChange}>
          {(data, isStale) => (
            <Month
              data={data}
              search={isStale ? { ...search, ...noDay } : search}
              isStale={isStale}
              onChange={onChange}
              onGoTo={goTo}
              onTurn={turn}
            />
          )}
        </Answer>
      </div>
    </div>
  );
}

interface MonthProps extends MonthTabProps {
  data: CalendarMonth;
  isStale: boolean;
  onGoTo: (month: string) => void;
  onTurn: ComponentProps<typeof MonthGrid>['onTurn'];
}

function Month({ data, isStale, search, onChange, onGoTo, onTurn }: MonthProps) {
  const isNarrow = useMediaQuery('(width < 40rem)');
  const { nameOf } = useAccounts();
  const { whole, remember, finalFocus } = useDayOpener();
  const keepNamed = useNamedMonth(search);
  const { month, days, totals, horizon } = data;
  function openDay(day: string, from: Element) {
    // Its month is no longer the one asked for.
    if (isStale) return;
    remember(from);
    // With its month, or the page would turn to the next one behind the open day.
    keepNamed(data);
    onChange({ month, day });
  }
  return (
    <div ref={whole} className="space-y-4">
      <HorizonNote horizon={horizon} until={periodRange(month).to} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 {...restProps()} className="text-muted-foreground outline-none">
          In and out in {formatMonth(month)}
        </h2>
        <p className="font-medium">
          {totals.length > 0 ? (
            <Totals totals={totals} />
          ) : (
            <span className="text-muted-foreground">Nothing in or out</span>
          )}
        </p>
      </div>
      {isNarrow ? (
        <MonthAgenda data={data} onOpenDay={openDay} />
      ) : (
        <MonthGrid data={data} onOpenDay={openDay} onTurn={onTurn} />
      )}
      <MonthLegend />
      <p className="text-xs text-muted-foreground">
        A transfer with only one side recorded counts in one account until you enter the other.
      </p>
      <MonthDayPanel
        open={days.find(({ date }) => date === search.day) ?? null}
        accountIds={search.account ? accountIdsText.parse(search.account) : undefined}
        nameOf={nameOf}
        onClose={() => onGoTo(month)}
        finalFocus={finalFocus}
      />
    </div>
  );
}
