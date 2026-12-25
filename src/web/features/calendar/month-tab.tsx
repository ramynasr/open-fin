import { accountIdsText, type CalendarMonth } from '@/shared/calendar';
import { periodOf, periodRange } from '@/shared/dates';
import { MonthSwitcher } from '@/web/components/month-switcher';
import { formatMonth } from '@/web/lib/date-text';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { Answer, ChosenAccounts, HorizonNote, useAccounts } from './calendar-parts';
import { type CalendarSearch, noDay, type OnChange } from './calendar-search';
import { restProps, useDayOpener } from './day-sheet';
import { Totals } from './entry-text';
import { MonthDayPanel } from './month-day-panel';
import { MonthAgenda, MonthGrid, MonthLegend } from './month-grid';
import { useCalendarMonth } from './queries';

interface MonthTabProps {
  search: CalendarSearch;
  onChange: OnChange;
}

/** What is due and what happened, day by day in a month. */
export function MonthTab({ search, onChange }: MonthTabProps) {
  const answer = useCalendarMonth(search);
  const month = search.month ?? (answer.data && periodOf(answer.data.today, 'month'));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <ChosenAccounts search={search} placeholder="All accounts" onChange={onChange} />
        {month && (
          <MonthSwitcher
            value={month}
            onChange={(next) => {
              const isCurrent = answer.data && next === periodOf(answer.data.today, 'month');
              onChange({ month: isCurrent ? undefined : next, ...noDay });
            }}
          />
        )}
      </div>
      <Answer {...answer} label="Loading the calendar" onChange={onChange}>
        {(data, isStale) => (
          <Month
            data={data}
            search={isStale ? { ...search, ...noDay } : search}
            onChange={onChange}
          />
        )}
      </Answer>
    </div>
  );
}

function Month({ data, search, onChange }: MonthTabProps & { data: CalendarMonth }) {
  const isNarrow = useMediaQuery('(width < 40rem)');
  const { nameOf } = useAccounts();
  const { whole, remember, finalFocus } = useDayOpener();
  const { month, days, totals, horizon } = data;
  const View = isNarrow ? MonthAgenda : MonthGrid;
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
      <View
        data={data}
        onOpenDay={(day) => {
          remember();
          onChange({ day });
        }}
      />
      <MonthLegend />
      <MonthDayPanel
        open={days.find(({ date }) => date === search.day) ?? null}
        accountIds={search.account ? accountIdsText.parse(search.account) : undefined}
        nameOf={nameOf}
        onClose={() => onChange(noDay)}
        finalFocus={finalFocus}
      />
    </div>
  );
}
