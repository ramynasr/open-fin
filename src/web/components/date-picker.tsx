import { CalendarDays } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { today, toIsoDate } from '@/shared/dates';
import { Calendar } from '@/web/components/ui/calendar';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/web/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import { parseDate } from '@/web/lib/date-text';
import { useTypedValue } from '@/web/lib/use-typed-value';

interface DatePickerProps
  extends Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'onBlur' | 'ref' | 'type'> {
  /** `YYYY-MM-DD`. Null when empty, or when the text is not a date. */
  value: string | null;
  onChange: (value: string | null) => void;
}

/** A date, typed in several ways ("2026-03-09", "9 mar", "today") or taken from a calendar. */
export function DatePicker({ value, onChange, ...props }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const field = useTypedValue({
    value,
    onChange,
    format: (date) => date,
    parse: (text) => parseDate(text, today()),
    hint: 'Enter a date, such as 2026-03-09 or 9 mar',
  });
  // The calendar works with days on this machine's clock.
  const selected = value ? new Date(`${value}T00:00:00`) : undefined;

  return (
    <InputGroup>
      <InputGroupInput autoComplete="off" placeholder="YYYY-MM-DD" {...props} {...field} />
      <InputGroupAddon align="inline-end">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <InputGroupButton
                size="icon-xs"
                aria-label="Open the calendar"
                disabled={props.disabled}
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
              defaultMonth={selected}
              onSelect={(day) => {
                // Choosing the selected day again keeps it.
                if (day) onChange(toIsoDate(day));
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );
}
