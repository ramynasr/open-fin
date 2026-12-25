import { cn } from 'cn';
import { type ReactNode, useEffect, useRef } from 'react';
import type { ChartGroup, ChartPeriod } from '@/web/lib/chart-groups';
import { type ChartProps, chartPlaceholder } from './chart-frame';
import type { ChartSelection } from './charts';

export interface HeatgridColumn {
  key: string;
  heading: string;
  /** Also runs for the totals row. */
  cell: (group: ChartGroup) => ReactNode;
}

interface HeatgridProps extends Omit<ChartProps, 'formatTick'> {
  /** Heading of the first column, for example "Category". */
  groupHeading?: string;
  periods: readonly ChartPeriod[];
  groups: readonly ChartGroup[];
  /**
   * The last row. The caller adds it up, because a line with two tags counts under both of them
   * but once in the total.
   */
  totals?: ChartGroup;
  /** Columns after the periods, for example a total, a change or a `Sparkline`. */
  extraColumns?: readonly HeatgridColumn[];
  /** Opens one cell. For a cell of the totals row, `isTotal` is set: open all groups then. */
  onSelect?: (selection: ChartSelection) => void;
  /** Opens one group over all periods. One without a figure in any of them has nothing to open. */
  onSelectGroup?: (group: ChartGroup) => void;
}

/** How strongly to shade a cell, from 0 to 1. */
export function heatLevel(value: number | null, largest: number): number {
  return value === null || largest === 0 ? 0 : Math.abs(value) / largest;
}

/** Stays light enough for the figure on top to read. Money coming back gets its own hue. */
const heatColor = (value: number | null, largest: number) =>
  `color-mix(in oklab, var(${(value ?? 0) < 0 ? '--chart-3' : '--chart-1'}) ${Math.round(heatLevel(value, largest) * 45)}%, transparent)`;

const headingLook = 'border-b px-2.5 py-2 text-xs font-medium text-muted-foreground';
const nameLook = 'block max-sm:line-clamp-2 max-sm:leading-tight max-sm:wrap-anywhere sm:truncate';
const buttonLook =
  'rounded-sm outline-none hover:ring-1 hover:ring-input focus-visible:ring-2 focus-visible:ring-ring';

/** Groups against periods, shaded by size, to find the months that stand out. */
export function Heatgrid({
  label,
  status,
  onRetry,
  emptyText,
  className,
  groupHeading = 'Group',
  periods,
  groups,
  totals,
  extraColumns = [],
  formatValue,
  onSelect,
  onSelectGroup,
}: HeatgridProps) {
  const frame = useRef<HTMLDivElement>(null);
  const isEmpty = groups.length === 0 || periods.length === 0;
  const last = isEmpty ? undefined : periods.at(-1)?.key;
  const columns = periods.length + extraColumns.length;
  useEffect(() => {
    const { current: box } = frame;
    if (!last || !box) return;
    const end = () => box.scrollWidth - box.clientWidth;
    // The end of the grid, with older periods a scroll away. Where that would leave no period in
    // view, as on a phone, the latest one stands beside the names.
    const place = () => {
      const [names, ...others] = box.querySelectorAll<HTMLElement>('thead th');
      const latest = others[others.length - 1 - (columns - periods.length)];
      if (names && latest) {
        box.scrollLeft = Math.min(end(), latest.offsetLeft - names.offsetWidth);
      }
      return box.scrollLeft;
    };
    let placed = place();
    // The columns change width when the font arrives. Someone who has scrolled is left alone.
    const observer = new ResizeObserver(() => {
      if (Math.abs(box.scrollLeft - Math.min(placed, end())) <= 1) placed = place();
    });
    for (const element of [box, ...box.children]) observer.observe(element);
    return () => observer.disconnect();
  }, [last, columns, periods.length]);
  const state = { label, status, onRetry, emptyText, className: cn('h-56', className), isEmpty };
  const placeholder = chartPlaceholder(state);
  if (placeholder) return placeholder;

  const largest = Math.max(
    0,
    ...groups.flatMap(({ values }) => values.map((value) => Math.abs(value ?? 0))),
  );

  const row = (group: ChartGroup, isTotal?: true) => (
    <tr key={group.key} className={cn(isTotal && 'font-semibold *:border-t')}>
      <th
        scope="row"
        title={group.label}
        className="sticky left-0 z-10 max-w-36 min-w-36 bg-card px-2.5 text-left font-medium max-sm:py-1 sm:max-w-44 sm:min-w-40"
      >
        {onSelectGroup && !isTotal && group.values.some((value) => value !== null) ? (
          <button
            type="button"
            className={cn(
              buttonLook,
              '-mx-1 block max-w-full px-1 text-left focus-visible:ring-inset',
            )}
            onClick={() => onSelectGroup(group)}
          >
            <span className={nameLook}>{group.label}</span>
          </button>
        ) : (
          <span className={nameLook}>{group.label}</span>
        )}
      </th>
      {periods.map((period, index) => {
        const value = group.values[index] ?? null;
        const text = value === null ? '–' : formatValue(value);
        return (
          <td key={period.key} className="p-px">
            <div
              className="flex h-8 min-w-16 rounded-sm"
              style={{ backgroundColor: isTotal ? undefined : heatColor(value, largest) }}
            >
              {onSelect && value !== null ? (
                <button
                  type="button"
                  aria-label={`${group.label}, ${period.label}: ${text}`}
                  className={cn(buttonLook, 'flex-1 px-2 text-right')}
                  onClick={() => onSelect({ period, group, ...(isTotal && { isTotal }) })}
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
      {extraColumns.map((column) => (
        <td key={column.key} className="px-2.5 text-right">
          {column.cell(group)}
        </td>
      ))}
    </tr>
  );

  return (
    // Positioned, so that text for screen readers in a cell scrolls with it and does not widen the page.
    <div
      ref={frame}
      className={cn('relative scroll-pl-40 overflow-x-auto rounded-xl border bg-card', className)}
    >
      <table aria-label={label} className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            <th scope="col" className={cn(headingLook, 'sticky left-0 z-10 bg-card text-left')}>
              {groupHeading}
            </th>
            {[...periods, ...extraColumns.map(({ key, heading }) => ({ key, label: heading }))].map(
              (column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(headingLook, 'text-right whitespace-nowrap')}
                >
                  {column.label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => row(group))}
          {totals && row(totals, true)}
        </tbody>
      </table>
    </div>
  );
}
