import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addPeriods, periodsIn, periodUnit } from '@/shared/dates';
import { MonthSwitcher } from '@/web/components/month-switcher';
import { Button } from '@/web/components/ui/button';
import { periodLabel } from '@/web/features/reports/report-search';
import { LabelledSelect } from './labelled-select';

interface PeriodSwitcherProps {
  value: string;
  onChange: (period: string) => void;
  /** The day the records begin. Null without any. */
  since: string | null;
  /** The current period, which is the last to choose. */
  max: string;
}

/** The month, quarter or year of the page: one step back or forward, or a jump to any other. */
export function PeriodSwitcher({ value, onChange, since, max }: PeriodSwitcherProps) {
  const unit = periodUnit(value);
  const first = periodsIn({ from: since ?? max, to: since ?? max }, unit)[0] ?? max;
  // A link can lead to before the records.
  const min = first < value ? first : value;
  if (unit === 'month') {
    return <MonthSwitcher value={value} onChange={onChange} min={min} max={max} />;
  }
  const options: string[] = [];
  for (let key = max; key >= min; key = addPeriods(key, -1)) options.push(key);
  const [previous, next] = [addPeriods(value, -1), addPeriods(value, 1)];
  return (
    <div className="inline-flex items-center gap-1">
      <Button
        variant="outline"
        size="icon"
        aria-label={`Previous ${unit}`}
        disabled={previous < min}
        onClick={() => onChange(previous)}
      >
        <ChevronLeft aria-hidden />
      </Button>
      <LabelledSelect
        label={unit === 'quarter' ? 'Quarter to show' : 'Year to show'}
        value={value}
        options={options.map((key) => ({ value: key, label: periodLabel(key) }))}
        onChange={onChange}
        className="min-w-28"
      />
      <Button
        variant="outline"
        size="icon"
        aria-label={`Next ${unit}`}
        disabled={next > max}
        onClick={() => onChange(next)}
      >
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}
