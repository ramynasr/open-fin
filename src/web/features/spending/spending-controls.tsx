import { comparisonsFor } from '@/shared/comparison';
import { periodOf } from '@/shared/dates';
import { spendingGroupings, spendingUnits } from '@/shared/spending';
import { FilterBar } from '@/web/components/filter-bar';
import { LabelledSelect } from '@/web/components/labelled-select';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Setting } from '@/web/features/reports/report-controls';
import { groupingLabels } from '@/web/features/reports/report-search';
import { filterTypes } from '@/web/lib/filter-chips';
import type { FilterChange, OwnParams } from '@/web/lib/url-filter';
import { PeriodSwitcher } from './period-switcher';
import {
  compareLabel,
  currentParams,
  periodParams,
  type readSearch,
  samePlace,
  views,
} from './spending-search';

/** The page has controls of its own for the dates, and is about spending only. */
const offeredFilters = filterTypes.filter((type) => type !== 'date' && type !== 'kind');
const unitLabels = { month: 'Month', quarter: 'Quarter', year: 'Year' } as const;
const viewLabels = {
  bars: 'Over time',
  shares: 'Shares',
  flow: 'Flow',
  grid: 'Grid',
  list: 'List',
} as const;

interface SpendingControlsProps {
  state: ReturnType<typeof readSearch>;
  on: string;
  since: string | null;
  /** Changes the filter, some of the page's own search params, or both in one step. */
  onChange: (change: FilterChange, own?: OwnParams) => void;
}

/** Everything that decides what the page shows. */
export function SpendingControls({ state, on, since, onChange }: SpendingControlsProps) {
  const { query, unit, filter, view, isChosen } = state;
  const set = (own: OwnParams) => onChange((previous) => previous, own);
  const goTo = (period: string) => set(periodParams(period));
  return (
    <section aria-label="Spending settings" className="mb-6 space-y-4">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 *:min-w-0">
        <Setting label="Length">
          <SegmentedControl
            label="Length"
            options={spendingUnits.map((value) => ({ value, label: unitLabels[value] }))}
            value={unit}
            onChange={(next) =>
              isChosen ? goTo(samePlace(query.period, next, on)) : set(currentParams(next))
            }
          />
        </Setting>
        <Setting label="Period">
          <PeriodSwitcher
            value={query.period}
            onChange={goTo}
            since={since}
            max={periodOf(on, unit)}
          />
        </Setting>
        <Setting label="Compare with">
          <LabelledSelect
            label="Compare with"
            value={query.compare}
            options={comparisonsFor(unit).map((value) => ({
              value,
              label: compareLabel(value, unit),
            }))}
            onChange={(compare) => set({ compare: compare === 'prior' ? undefined : compare })}
            className="w-52 max-w-full"
          />
        </Setting>
        <Setting label="Group by">
          <SegmentedControl
            label="Group by"
            options={spendingGroupings.map((value) => ({ value, label: groupingLabels[value] }))}
            value={query.by}
            onChange={(by) => set({ by: by === 'category' ? undefined : by })}
          />
        </Setting>
        <Setting label="View">
          <SegmentedControl
            label="View"
            options={views.map((value) => ({ value, label: viewLabels[value] }))}
            value={view}
            onChange={(next) => set({ view: next === 'bars' ? undefined : next })}
          />
        </Setting>
      </div>
      <FilterBar value={filter} onChange={onChange} types={offeredFilters} />
    </section>
  );
}
