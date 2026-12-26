import type { ReactNode } from 'react';
import type { DateRangeSpec } from '@/shared/dates';
import type { Filter } from '@/shared/filters';
import { reportBuckets, reportGroupings, reportTypes } from '@/shared/reports';
import { type ChartKind, reportViews } from '@/shared/saved-reports';
import { DateRangePicker } from '@/web/components/date-range-picker';
import { FilterBar } from '@/web/components/filter-bar';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Switch } from '@/web/components/ui/switch';
import { categoriesAbove } from '@/web/lib/category-path';
import { filterTypes } from '@/web/lib/filter-chips';
import { useReference } from '@/web/lib/reference';
import type { FilterChange, OwnParams } from '@/web/lib/url-filter';
import { CompareControl } from './compare-control';
import { groupingLabels, type ReportState, typeLabels } from './report-search';

/** The report has a control of its own for the dates, and its type stands for the kind. */
const offeredFilters = filterTypes.filter((type) => type !== 'date' && type !== 'kind');

const bucketLabels = { month: 'Month', quarter: 'Quarter', year: 'Year' } as const;
const chartLabels: Record<ChartKind, string> = {
  bars: 'Bars',
  donut: 'Donut',
  time: 'Over time',
};
const viewLabels = { totals: 'Totals', matrix: 'By period' } as const;
const levelLabels = ['Main', 'Sub-categories'];

const optionsOf = <V extends string>(values: readonly V[], labels: Record<V, string>) =>
  values.map((value) => ({ value, label: labels[value] }));

interface ReportControlsProps {
  state: ReportState;
  /** Whether two periods are side by side, which takes the place of any other chart and table. */
  isCompared: boolean;
  /** Changes the filter, some of the page's own search params, or both in one step. */
  onChange: (change: FilterChange, own?: OwnParams) => void;
}

/** Everything that decides what a report shows. Controls that would change nothing are left out. */
export function ReportControls({ state, isCompared, onChange }: ReportControlsProps) {
  const { data: reference } = useReference();
  const { config, filter, view, charts, chart, compare, isOneMonth, today } = state;
  const { type, by, level, bucket, refunds, excluded } = config;
  const set = (own: OwnParams) => onChange((previous) => previous, own);

  const byId = new Map(reference?.categories.map((category) => [category.id, category]));
  const depth = Math.max(2, ...[...byId.values()].map((c) => categoriesAbove(c, byId).length + 1));
  const levels = Array.from({ length: Math.min(depth, 9) }, (_, index) => ({
    value: String(index + 1),
    label: levelLabels[index] ?? `Level ${index + 1}`,
  }));

  const { dates, ...others } = filter;
  const setOthers = (change: FilterChange, own: OwnParams) =>
    onChange((previous) => {
      const { dates: kept, ...rest } = previous;
      const next = typeof change === 'function' ? change(rest) : change;
      return { ...next, ...(kept && { dates: kept }) };
    }, own);

  return (
    <section aria-label="Report settings" className="mb-6 space-y-4">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 *:min-w-0">
        <Setting label="Report">
          <SegmentedControl
            label="Report"
            options={optionsOf(reportTypes, typeLabels)}
            value={type}
            onChange={(type) => set({ type })}
          />
        </Setting>
        <Setting label="Dates">
          <div className="w-60 max-w-full">
            <DateRangePicker
              label="Dates"
              allowAny={false}
              value={dates}
              onChange={(dates: DateRangeSpec | null) =>
                onChange((previous: Filter) => ({ ...previous, dates: dates ?? undefined }))
              }
            />
          </div>
        </Setting>
        <Setting label="Compare with">
          <CompareControl
            {...{ dates, today }}
            value={compare}
            onChange={(compare) => set({ compare })}
          />
        </Setting>
        {type !== 'net' && (
          <Setting label="Group by">
            <SegmentedControl
              label="Group by"
              options={optionsOf(reportGroupings, groupingLabels)}
              value={by}
              onChange={(by) => set({ by })}
            />
          </Setting>
        )}
        {type !== 'net' && by === 'category' && (
          <Setting label="Categories">
            <SegmentedControl
              label="Categories"
              options={levels}
              value={String(level)}
              onChange={(level) => set({ level })}
            />
          </Setting>
        )}
        {type !== 'net' && !isCompared && (
          <Setting label="Chart">
            <SegmentedControl
              label="Chart"
              options={optionsOf(charts, chartLabels)}
              value={chart}
              onChange={(chart) => set({ chart })}
            />
          </Setting>
        )}
        {type !== 'net' && !isCompared && (
          <Setting label="Table">
            <SegmentedControl
              label="Table"
              options={optionsOf(reportViews, viewLabels)}
              value={view}
              onChange={(view) => set({ view })}
            />
          </Setting>
        )}
        {!isCompared &&
          (type === 'net' || view === 'matrix' || (chart === 'time' && !isOneMonth)) && (
            <Setting label="Per">
              <SegmentedControl
                label="Per"
                options={optionsOf(reportBuckets, bucketLabels)}
                value={bucket}
                onChange={(bucket) => set({ bucket })}
              />
            </Setting>
          )}
        {type !== 'income' && (
          <Setting label="Refunds">
            <SegmentedControl
              label="Refunds"
              options={[
                { value: 'net', label: 'Taken off' },
                { value: 'separate', label: 'Shown apart' },
              ]}
              value={refunds}
              onChange={(refunds) => set({ refunds })}
            />
          </Setting>
        )}
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control */}
        <label className="flex h-8 tap-high cursor-pointer items-center gap-2">
          <Switch
            checked={excluded === 'show'}
            onCheckedChange={(isOn) => set({ excluded: isOn ? 'show' : undefined })}
          />
          Count what is left out of reports
        </label>
      </div>
      <FilterBar value={others} onChange={setOthers} types={offeredFilters} />
    </section>
  );
}

/** The controls name themselves for screen readers. */
export function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex max-w-full flex-col items-start gap-1 *:max-w-full">
      <div aria-hidden className="text-xs text-muted-foreground">
        {label}
      </div>
      {children}
    </div>
  );
}
