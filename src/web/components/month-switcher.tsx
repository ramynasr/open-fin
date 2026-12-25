import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import { addPeriods, periodOf } from '@/shared/dates';
import { Button } from '@/web/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import { formatMonth, monthNames } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';

interface MonthSwitcherProps {
  /** `YYYY-MM`, like the limits. */
  value: string;
  onChange: (month: string) => void;
  min?: string;
  max?: string;
  /** Where "This month" leads: the month of the server, unless the page has another. */
  thisMonth?: string;
}

/** The month a page is about: one step back or forward, or a jump to any other. */
export function MonthSwitcher({
  value,
  onChange,
  min = '',
  max = '9999',
  thisMonth: givenMonth,
}: MonthSwitcherProps) {
  const serverMonth = periodOf(useToday(), 'month');
  const thisMonth = givenMonth ?? serverMonth;
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState('');
  const current = useRef<HTMLButtonElement>(null);
  const isAllowed = (month: string) => month >= min && month <= max;
  const [previous, next] = [addPeriods(value, -1), addPeriods(value, 1)];
  const [yearBefore, yearAfter] = year ? [addPeriods(year, -1), addPeriods(year, 1)] : ['', ''];

  function choose(month: string) {
    setOpen(false);
    onChange(month);
  }

  return (
    <div className="inline-flex items-center gap-1">
      <Button
        variant="outline"
        size="icon"
        aria-label="Previous month"
        disabled={!isAllowed(previous)}
        onClick={() => onChange(previous)}
      >
        <ChevronLeft aria-hidden />
      </Button>
      <Popover
        open={open}
        onOpenChange={(opens) => {
          setYear(value.slice(0, 4));
          setOpen(opens);
        }}
      >
        <PopoverTrigger
          render={<Button variant="ghost" className="min-w-36" />}
          aria-label={`${formatMonth(value)}, choose another month`}
        >
          {formatMonth(value)}
        </PopoverTrigger>
        <PopoverContent
          aria-label="Choose a month"
          initialFocus={() => current.current ?? true}
          className="w-64"
        >
          <div className="flex items-center justify-between">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Previous year"
              disabled={`${yearBefore}-12` < min}
              onClick={() => setYear(yearBefore)}
            >
              <ChevronLeft aria-hidden />
            </Button>
            <span role="status" className="font-medium">
              {year}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Next year"
              disabled={`${yearAfter}-01` > max}
              onClick={() => setYear(yearAfter)}
            >
              <ChevronRight aria-hidden />
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {monthNames.map((name, index) => {
              const month = `${year}-${String(index + 1).padStart(2, '0')}`;
              const isCurrent = month === value;
              return (
                <Button
                  key={name}
                  ref={isCurrent ? current : undefined}
                  variant={isCurrent ? 'default' : 'ghost'}
                  aria-label={name}
                  aria-pressed={isCurrent}
                  disabled={!isAllowed(month)}
                  onClick={() => choose(month)}
                >
                  {name.slice(0, 3)}
                </Button>
              );
            })}
          </div>
          {isAllowed(thisMonth) && (
            <Button variant="outline" onClick={() => choose(thisMonth)}>
              This month
            </Button>
          )}
        </PopoverContent>
      </Popover>
      <Button
        variant="outline"
        size="icon"
        aria-label="Next month"
        disabled={!isAllowed(next)}
        onClick={() => onChange(next)}
      >
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}
