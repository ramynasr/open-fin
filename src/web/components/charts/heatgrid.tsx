import type { ChartGroup, ChartPeriod } from '@/web/lib/chart-groups';
import type { ChartSelection } from './charts';

interface HeatgridProps {
  label: string;
  /** Heading of the first column, for example "Category". */
  groupHeading?: string;
  periods: readonly ChartPeriod[];
  groups: readonly ChartGroup[];
  formatValue: (value: number) => string;
  onSelect?: (selection: ChartSelection) => void;
}

/** How strongly to shade a cell, from 0 to 1. */
export function heatLevel(value: number | null, largest: number): number {
  return value === null || largest === 0 ? 0 : Math.abs(value) / largest;
}

/** Stays light enough for the figure on top to read. Money coming back gets its own hue. */
const heatColor = (value: number | null, largest: number) =>
  `color-mix(in oklab, var(${(value ?? 0) < 0 ? '--chart-3' : '--chart-1'}) ${Math.round(heatLevel(value, largest) * 45)}%, transparent)`;

/** Groups against periods, shaded by size, to find the months that stand out. */
export function Heatgrid({
  label,
  groupHeading = 'Group',
  periods,
  groups,
  formatValue,
  onSelect,
}: HeatgridProps) {
  const largest = Math.max(
    0,
    ...groups.flatMap(({ values }) => values.map((value) => Math.abs(value ?? 0))),
  );
  const heading = 'border-b px-2.5 py-2 text-xs font-medium text-muted-foreground';
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table aria-label={label} className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            <th scope="col" className={`${heading} sticky left-0 z-10 bg-card text-left`}>
              {groupHeading}
            </th>
            {periods.map((period) => (
              <th
                key={period.key}
                scope="col"
                className={`${heading} text-right whitespace-nowrap`}
              >
                {period.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={group.key}>
              <th
                scope="row"
                className="sticky left-0 z-10 max-w-36 truncate bg-card px-2.5 text-left font-medium"
              >
                {group.label}
              </th>
              {periods.map((period, index) => {
                const value = group.values[index] ?? null;
                const text = value === null ? '–' : formatValue(value);
                return (
                  <td key={period.key} className="p-px">
                    <div
                      className="flex h-8 min-w-16 rounded-sm"
                      style={{ backgroundColor: heatColor(value, largest) }}
                    >
                      {onSelect && value !== null ? (
                        <button
                          type="button"
                          aria-label={`${group.label}, ${period.label}: ${text}`}
                          className="flex-1 rounded-sm px-2 text-right outline-none hover:ring-1 hover:ring-input focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onSelect({ period, group })}
                        >
                          {text}
                        </button>
                      ) : (
                        <span className="flex-1 self-center px-2 text-right">{text}</span>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
