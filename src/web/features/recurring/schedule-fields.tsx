import { cn } from 'cn';
import { longestIntervals, nextOccurrences, type Schedule } from '@/shared/recurrence';
import { Field, type FieldProps } from '@/web/components/field';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { formatDate } from '@/web/lib/date-text';
import { type TypedFieldProps, useTypedValue } from '@/web/lib/use-typed-value';
import {
  formatDays,
  formatYearDays,
  parseDays,
  parseYearDays,
  type ScheduleDraft,
  toSchedule,
} from './schedule-draft';
import { describeSchedule, nthName, weekdayNames, weekdayOrder } from './schedule-text';

const everyLabels: Record<Schedule['every'], string> = {
  once: 'Once',
  day: 'By the day',
  week: 'By the week',
  month: 'By the month',
  year: 'By the year',
  dates: 'On fixed days of the year',
};
const units = { day: 'days', week: 'weeks', month: 'months', year: 'years' };
const nthOptions = [1, 2, 3, 4, 5, -1];
const weekdayItems = Object.fromEntries(weekdayNames.map((name, day) => [String(day), name]));

interface TypedProps<T> extends TypedFieldProps {
  value: T | null;
  onChange: (value: T | null) => void;
  format: (value: T) => string;
  parse: (text: string) => T | null;
  /** What to say about text that cannot be read. */
  problem: string;
}

function TypedInput<T>({ value, onChange, format, parse, problem, ...props }: TypedProps<T>) {
  // The field goes by text. It tells its own changes from others by comparing, and the form gives a
  // list back as a copy, which would then replace what is being typed.
  const read = (text: string) => {
    const next = parse(text);
    return next === null ? null : format(next);
  };
  const field = useTypedValue(
    {
      value: value === null ? null : format(value),
      onChange: (text) => onChange(text === null ? null : parse(text)),
      format: (text) => text,
      parse: read,
      hint: problem,
    },
    props,
  );
  return <Input autoComplete="off" {...field.input} />;
}

const readInterval = (longest: number) => (text: string) =>
  /^\s*\d+\s*$/.test(text) && Number(text) >= 1 && Number(text) <= longest ? Number(text) : null;

interface ScheduleFieldsProps {
  value: ScheduleDraft;
  onChange: (value: ScheduleDraft) => void;
  error: FieldProps['error'];
}

/** How often something repeats. The first date is a field of the form around it. */
export function ScheduleFields({ value, onChange, error }: ScheduleFieldsProps) {
  const { every, interval, monthBy } = value;
  const change = (changes: Partial<ScheduleDraft>) => onChange({ ...value, ...changes });
  const unit = every in units ? (every as keyof typeof units) : null;

  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label="Repeats" error={error}>
          {({ id, ...props }) => (
            <Select
              items={everyLabels}
              value={every}
              onValueChange={(next) => next && change({ every: next })}
            >
              <SelectTrigger id={id} className="w-full" {...props}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {(Object.keys(everyLabels) as Schedule['every'][]).map((option) => (
                  <SelectItem key={option} value={option}>
                    {everyLabels[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        {unit && (
          <Field
            label={`Every how many ${units[unit]}`}
            hint={every === 'month' && 'With 3 it is quarterly'}
          >
            {(props) => (
              <TypedInput
                inputMode="numeric"
                required
                value={interval}
                onChange={(next) => change({ interval: next })}
                format={String}
                parse={readInterval(longestIntervals[unit])}
                problem={`Enter a whole number from 1 to ${longestIntervals[unit]}`}
                {...props}
              />
            )}
          </Field>
        )}
      </div>
      {every === 'week' && (
        <Toggles
          label="Weekdays"
          options={weekdayOrder}
          nameOf={(day) => weekdayNames[day] ?? ''}
          textOf={(day) => weekdayNames[day]?.slice(0, 3)}
          value={value.weekdays}
          onChange={(weekdays) => change({ weekdays })}
        />
      )}
      {every === 'month' && (
        <Field label="Goes by">
          <SegmentedControl
            label="Goes by"
            options={[
              { value: 'day', label: 'Day of the month' },
              { value: 'weekday', label: 'Weekday' },
            ]}
            value={monthBy}
            onChange={(next) => change({ monthBy: next })}
          />
        </Field>
      )}
      {every === 'month' && monthBy === 'day' && (
        <Field label="Days of the month" hint="For twice a month, enter two: 1, 15. Or enter last.">
          {(props) => (
            <TypedInput
              required
              value={value.days}
              onChange={(days) => change({ days })}
              format={formatDays}
              parse={parseDays}
              problem="Enter days from 1 to 31, such as 1, 15"
              {...props}
            />
          )}
        </Field>
      )}
      {every === 'month' && monthBy === 'weekday' && (
        <>
          <Toggles
            label="Which ones in the month"
            options={nthOptions}
            nameOf={nthName}
            value={value.nths}
            onChange={(nths) => change({ nths })}
          />
          <Field label="Weekday">
            {({ id, ...props }) => (
              <Select
                items={weekdayItems}
                value={String(value.weekday)}
                onValueChange={(next) => next && change({ weekday: Number(next) })}
              >
                <SelectTrigger id={id} className="w-full" {...props}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {weekdayOrder.map((day) => (
                    <SelectItem key={day} value={String(day)}>
                      {weekdayNames[day]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </>
      )}
      {every === 'dates' && (
        <Field label="Days of the year" hint="Such as Jan 15, Jul 15">
          {(props) => (
            <TypedInput
              required
              value={value.dates}
              onChange={(dates) => change({ dates })}
              format={formatYearDays}
              parse={parseYearDays}
              problem="Enter days with their month, such as Jan 15, Jul 15"
              {...props}
            />
          )}
        </Field>
      )}
    </>
  );
}

interface TogglesProps {
  label: string;
  options: number[];
  nameOf: (option: number) => string;
  /** What a toggle shows. Without it, the name. */
  textOf?: (option: number) => string | undefined;
  value: number[];
  onChange: (value: number[]) => void;
}

/** Checkboxes that look like tiles, for a few options of which several can be on. */
function Toggles({ label, options, nameOf, textOf = nameOf, value, onChange }: TogglesProps) {
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="font-medium">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const isOn = value.includes(option);
          return (
            <label
              key={option}
              className={cn(
                'relative inline-flex h-9 min-w-11 tap-high cursor-pointer items-center justify-center rounded-lg border px-2.5 has-focus-visible:ring-2 has-focus-visible:ring-ring',
                isOn ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
              )}
            >
              <input
                type="checkbox"
                aria-label={nameOf(option)}
                checked={isOn}
                onChange={() =>
                  onChange(
                    isOn ? value.filter((other) => other !== option) : [...value, option].sort(),
                  )
                }
                className="absolute inset-0 cursor-pointer opacity-0"
              />
              {textOf(option)}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

interface SchedulePreviewProps {
  draft: ScheduleDraft;
  startDate: string | null;
  endDate: string | null;
  today: string;
  /** An account of the series is closed, so nothing is due whatever the schedule says. */
  isClosed: boolean;
}

/** The schedule in words, and the next three dates it gives. */
export function SchedulePreview(props: SchedulePreviewProps) {
  const { draft, startDate, endDate, today, isClosed } = props;
  const schedule = toSchedule(draft);
  const isKnown = schedule && startDate;
  const dates = isKnown ? nextOccurrences({ schedule, startDate, endDate }, today, 3) : [];
  return (
    <output className="sticky -top-4 z-10 block space-y-1 rounded-lg bg-muted px-3 py-2.5 shadow-sm">
      {isKnown ? (
        <>
          <span className="block font-medium">{describeSchedule(schedule, startDate)}</span>
          <span className="block text-muted-foreground">
            {isClosed
              ? 'Nothing is due while its account is closed'
              : dates.length > 0
                ? `Next: ${dates.map(formatDate).join(' · ')}`
                : 'Nothing falls due from today on'}
          </span>
        </>
      ) : (
        <span className="text-muted-foreground">
          Fill in the first date and how often it repeats to see when it falls due.
        </span>
      )}
    </output>
  );
}
