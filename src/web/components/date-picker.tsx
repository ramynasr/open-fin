import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { today, toIsoDate } from '@/shared/dates';
import { Calendar } from '@/web/components/ui/calendar';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/web/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import { formatDate, parseDate } from '@/web/lib/date-text';
import { type TypedFieldProps, useTypedValue } from '@/web/lib/use-typed-value';

interface DatePickerProps extends Omit<TypedFieldProps, 'min' | 'max'> {
  /** `YYYY-MM-DD`. Null when empty, or when the text is not a date that can be chosen. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** The first and last date that can be chosen. A date that is already there may lie outside. */
  min?: string;
  max?: string;
}

/** The calendar works with days on this machine's clock. */
const toDay = (date: string | null | undefined) =>
  date ? new Date(`${date}T00:00:00`) : undefined;

function hintFor(min?: string, max?: string) {
  if (min && max) return `Enter a date from ${formatDate(min)} to ${formatDate(max)}`;
  if (min) return `Enter a date on or after ${formatDate(min)}`;
  if (max) return `Enter a date on or before ${formatDate(max)}`;
  return 'Enter a date, such as 2026-03-09 or 9 mar';
}

/** A date, typed in several ways ("2026-03-09", "9 mar", "today") or taken from a calendar. */
export function DatePicker({ value, onChange, min, max, ...props }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const field = useTypedValue(
    {
      value,
      onChange,
      format: (date) => date,
      parse(text) {
        const date = parseDate(text, today());
        return date && (!min || date >= min) && (!max || date <= max) ? date : null;
      },
      hint: hintFor(min, max),
    },
    props,
  );
  const [selected, first, last] = [toDay(field.current), toDay(min), toDay(max)];

  return (
    <InputGroup>
      <InputGroupInput autoComplete="off" placeholder="YYYY-MM-DD" {...field.input} />
      <InputGroupAddon align="inline-end">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <InputGroupButton
                size="icon-xs"
                aria-label="Open the calendar"
                disabled={props.disabled || props.readOnly}
              />
            }
          >
            <CalendarDays aria-hidden />
          </PopoverTrigger>
          <PopoverContent align="end" aria-label="Calendar" className="w-auto p-1">
            <Calendar
              mode="single"
              autoFocus
              selected={selected}
              defaultMonth={selected ?? (max && max < today() ? last : first)}
              startMonth={first}
              endMonth={last}
              disabled={[...(first ? [{ before: first }] : []), ...(last ? [{ after: last }] : [])]}
              onSelect={(day) => {
                // Choosing the selected day again keeps it.
                if (day) field.set(toIsoDate(day));
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );
}
