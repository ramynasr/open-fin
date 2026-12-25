import { cn } from 'cn';
import { type FormEvent, useState } from 'react';
import { type DateRangeSpec, dateRangeSpec, type PeriodUnit, resolveRange } from '@/shared/dates';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import { describeRange, formatDate, presetOf, rangePresets } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { DatePicker } from './date-picker';
import { PickerButton } from './picker-button';
import { SegmentedControl } from './segmented-control';

interface DateRangePickerProps {
  label: string;
  /** The rule to store. Turn it into dates with `resolveRange` each time it is used. */
  value: DateRangeSpec | null;
  onChange: (value: DateRangeSpec | null) => void;
  /** Off where there must be a range. */
  allowAny?: boolean;
  /** Takes two dates and nothing else: no preset, and no rule that moves. */
  onlyDates?: boolean;
}

/** The dates a rule stands for today. */
function datesOf(spec: DateRangeSpec, today: string): string {
  const { from, to } = resolveRange(spec, today);
  return from ? describeRange({ kind: 'fixed', from, to }) : `Everything up to ${formatDate(to)}`;
}

/** A range of dates: a preset, two dates, or a rule that moves along with today's date. */
export function DateRangePicker({
  label,
  value,
  onChange,
  allowAny = true,
  onlyDates = false,
}: DateRangePickerProps) {
  const today = useToday();
  const [open, setOpen] = useState(false);
  const text = value ? describeRange(value) : 'Any date';

  function choose(next: DateRangeSpec | null) {
    setOpen(false);
    onChange(next);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<PickerButton />}
        aria-label={`${label}: ${text}`}
        title={value ? datesOf(value, today) : undefined}
      >
        {text}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="max-h-(--available-height) w-88 max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto"
      >
        {!onlyDates && (
          <div className="grid grid-cols-2 gap-0.5">
            {allowAny && (
              <Preset label="Any date" isCurrent={!value} onChoose={() => choose(null)} />
            )}
            {rangePresets.map((preset) => (
              <Preset
                key={preset.label}
                label={preset.label}
                isCurrent={value !== null && presetOf(value) === preset}
                onChoose={() => choose(preset.spec)}
              />
            ))}
          </div>
        )}
        <CustomRange start={value} onUse={choose} onlyDates={onlyDates} />
      </PopoverContent>
    </Popover>
  );
}

function Preset(props: { label: string; isCurrent: boolean; onChoose: () => void }) {
  return (
    <Button
      variant={props.isCurrent ? 'default' : 'ghost'}
      size="sm"
      className="justify-start font-normal"
      aria-pressed={props.isCurrent}
      onClick={props.onChoose}
    >
      {props.label}
    </Button>
  );
}

const customKinds = [
  { value: 'fixed', label: 'Between' },
  { value: 'since', label: 'Since' },
  { value: 'last-full', label: 'Full periods' },
  { value: 'recent', label: 'Recent' },
] as const;

const units = [
  { value: 'month', label: 'Months' },
  { value: 'quarter', label: 'Quarters' },
  { value: 'year', label: 'Years' },
] as const;

const explanations = {
  fixed: 'Always the same dates.',
  since: 'From this date up to today.',
  'last-full': 'Finished periods only, without the current one.',
  recent: 'The current period so far, and the ones before it.',
};

function CustomRange({
  start,
  onUse,
  onlyDates,
}: {
  onlyDates: boolean;
  start: DateRangeSpec | null;
  onUse: (spec: DateRangeSpec) => void;
}) {
  const today = useToday();
  const [draft, setDraft] = useState(() => ({
    kind: 'fixed' as Exclude<DateRangeSpec['kind'], 'all'>,
    from: null as string | null,
    to: null as string | null,
    unit: 'month' as PeriodUnit,
    ...(start?.kind !== 'all' && start),
    count: start && 'count' in start ? String(start.count) : '2',
  }));
  const change = (part: Partial<typeof draft>) => setDraft({ ...draft, ...part });
  const { data, error } = dateRangeSpec.safeParse({ ...draft, count: Number(draft.count) });
  const hasDates = draft.kind === 'fixed' || draft.kind === 'since';
  const problem =
    draft.kind === 'fixed' && draft.from && draft.to && error
      ? 'The range ends before it starts.'
      : draft.kind === 'since' && draft.from && draft.from > today
        ? 'The range starts after today.'
        : null;
  const spec = problem ? undefined : data;

  function submit(event: FormEvent) {
    event.preventDefault();
    // React passes the event on to a form around the picker.
    event.stopPropagation();
    if (spec) onUse(spec);
  }

  return (
    <form onSubmit={submit} className={cn('space-y-3', !onlyDates && 'border-t pt-3')}>
      {!onlyDates && (
        <SegmentedControl
          label="Kind of range"
          options={customKinds}
          value={draft.kind}
          onChange={(kind) => change({ kind })}
        />
      )}
      {hasDates ? (
        <div className="grid grid-cols-2 gap-2">
          <DatePicker
            aria-label="From"
            required
            value={draft.from}
            onChange={(from) => change({ from })}
          />
          {draft.kind === 'fixed' && (
            <DatePicker
              aria-label="To"
              required
              value={draft.to}
              onChange={(to) => change({ to })}
            />
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Input
            type="number"
            aria-label="How many"
            className="w-16"
            required
            min={1}
            max={120}
            value={draft.count}
            onChange={(event) => change({ count: event.target.value })}
          />
          <SegmentedControl
            label="Unit"
            options={units}
            value={draft.unit}
            onChange={(unit) => change({ unit })}
          />
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      ) : (
        <div className="text-muted-foreground">
          <p>{explanations[draft.kind]}</p>
          <p className="min-h-5 text-foreground">{spec && datesOf(spec, today)}</p>
        </div>
      )}
      <Button type="submit" variant="outline" className="w-full">
        Use this range
      </Button>
    </form>
  );
}
