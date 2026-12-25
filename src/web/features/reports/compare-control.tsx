import { chosenDates, type RangeComparison, rangesToCompare } from '@/shared/comparison';
import { type DateRange, type DateRangeSpec, periodRange, today } from '@/shared/dates';
import { DateRangePicker } from '@/web/components/date-range-picker';
import { LabelledSelect } from '@/web/components/labelled-select';
import { compareLabels } from './report-search';

const options = [
  { value: 'none', label: 'Nothing' },
  { value: 'prior', label: compareLabels.prior },
  { value: 'last-year', label: compareLabels['last-year'] },
  { value: 'chosen', label: compareLabels.chosen },
] as const;

const asText = ({ from, to }: DateRange): RangeComparison => `${from}..${to}`;

interface CompareControlProps {
  /** The dates of the report. */
  dates: DateRangeSpec;
  value: RangeComparison | undefined;
  onChange: (value: RangeComparison | undefined) => void;
}

/** What a report is compared with. "Other dates" start as those compared with so far. */
export function CompareControl({ dates, value, onChange }: CompareControlProps) {
  const chosen = value ? chosenDates(value) : null;
  function choose(kind: (typeof options)[number]['value']) {
    if (kind !== 'chosen') return onChange(kind === 'none' ? undefined : kind);
    const on = today();
    const lastYear = String(Number(on.slice(0, 4)) - 1);
    const { other } = rangesToCompare(dates, value ?? 'prior', on);
    onChange(asText(other ?? periodRange(lastYear)));
  }
  return (
    <div className="flex flex-wrap gap-2">
      <LabelledSelect
        label="Compare with"
        value={chosen ? 'chosen' : ((value as 'prior' | 'last-year' | undefined) ?? 'none')}
        options={options}
        onChange={choose}
        className="w-52 max-w-full"
      />
      {chosen && (
        <div className="w-60 max-w-full">
          <DateRangePicker
            label="Dates to compare with"
            allowAny={false}
            onlyDates
            value={{ kind: 'fixed', ...chosen }}
            onChange={(next) => next?.kind === 'fixed' && onChange(asText(next))}
          />
        </div>
      )}
    </div>
  );
}
