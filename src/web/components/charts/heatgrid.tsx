import { cn } from 'cn';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { ChartGroup, ChartPeriod } from '@/web/lib/chart-groups';
import { gridMove } from '@/web/lib/grid-keys';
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
const cellLook =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';
const buttonLook =
  'rounded-sm outline-none hover:ring-1 hover:ring-input focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Groups against periods, shaded by size, to find the months that stand out. With something to open it
 * is one Tab stop, with the arrow keys between its cells.
 */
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
  const helpId = useId();
  /** The cell that Tab stops at. It stays the same one when others come in front of it. */
  const [active, setActive] = useState({ row: '', column: 0 });
  const isEmpty = groups.length === 0 || periods.length === 0;
  const state = { label, status, onRetry, emptyText, className: cn('h-56', className), isEmpty };
  const placeholder = chartPlaceholder(state);
  const last = placeholder ? undefined : periods.at(-1)?.key;
  useEffect(() => {
    const { current: box } = frame;
    if (!last || !box) return;
    const end = () => box.scrollWidth - box.clientWidth;
    // The end of the grid, with older periods a scroll away. Where that would leave no period in
    // view, as on a phone, the latest one stands beside the names.
    const place = () => {
      const [names, ...others] = box.querySelectorAll<HTMLElement>('thead th');
      const latest = others[periods.length - 1];
      if (names && latest) {
        box.scrollLeft = Math.min(end(), latest.offsetLeft - names.offsetWidth);
      }
      return box.scrollLeft;
    };
    let placed = place();
    // The columns change width when the font arrives, and their number with the comparison.
    // Someone who has scrolled is left alone.
    const observer = new ResizeObserver(() => {
      if (Math.abs(box.scrollLeft - Math.min(placed, end())) <= 1) placed = place();
    });
    for (const element of [box, ...box.children]) observer.observe(element);
    return () => observer.disconnect();
  }, [last, periods.length]);
  if (placeholder) return placeholder;

  const largest = Math.max(
    0,
    ...groups.flatMap(({ values }) => values.map((value) => Math.abs(value ?? 0))),
  );

  const isGrid = Boolean(onSelect || onSelectGroup);
  const all = totals ? [...groups, totals] : groups;
  const size = { rows: all.length, columns: 1 + periods.length + extraColumns.length };
  const activeRow = all.findIndex(({ key }) => key === active.row);
  const place = { row: Math.max(activeRow, 0), column: Math.min(active.column, size.columns - 1) };
  /** For the cell of a column, or the button in it. */
  const stopAt = (group: ChartGroup, column: number) =>
    isGrid ? { tabIndex: all[place.row] === group && column === place.column ? 0 : -1 } : {};

  function handleKeyDown(event: KeyboardEvent) {
    const next = gridMove(event, place, size);
    if (!next) return;
    event.preventDefault();
    const row = frame.current?.querySelectorAll('tbody tr')[next.row];
    const cell = row?.children[next.column] as HTMLElement | undefined;
    (cell?.querySelector('button') ?? cell)?.focus();
  }
  function handleFocus({ target }: { target: Element }) {
    const cell = target.closest<HTMLTableCellElement>('td, th');
    const group = all[(cell?.parentElement as HTMLTableRowElement | null)?.sectionRowIndex ?? -1];
    if (cell && group) setActive({ row: group.key, column: cell.cellIndex });
  }

  const opens = (group: ChartGroup, isTotal = false) =>
    onSelectGroup && !isTotal && group.values.some((value) => value !== null);

  const row = (group: ChartGroup, isTotal?: true) => (
    <tr key={group.key} className={cn(isTotal && 'font-semibold *:border-t')}>
      <th
        scope="row"
        title={group.label}
        {...(!opens(group, isTotal) && stopAt(group, 0))}
        className={cn(
          cellLook,
          'sticky left-0 z-10 max-w-36 min-w-36 bg-card px-2.5 text-left font-medium max-sm:py-1 sm:max-w-44 sm:min-w-40',
        )}
      >
        {opens(group, isTotal) ? (
          <button
            type="button"
            {...stopAt(group, 0)}
            className={cn(
              buttonLook,
              '-mx-1 block max-w-full px-1 text-left focus-visible:ring-inset',
            )}
            onClick={() => onSelectGroup?.(group)}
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
        const stop = stopAt(group, index + 1);
        const isButton = onSelect && value !== null;
        return (
          <td key={period.key} {...(!isButton && stop)} className={cn(cellLook, 'p-px')}>
            <div
              className="flex h-8 min-w-16 rounded-sm"
              style={{ backgroundColor: isTotal ? undefined : heatColor(value, largest) }}
            >
              {isButton ? (
                <button
                  type="button"
                  {...stop}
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
      {extraColumns.map((column, index) => (
        <td
          key={column.key}
          {...stopAt(group, 1 + periods.length + index)}
          className={cn(cellLook, 'px-2.5 text-right')}
        >
          {column.cell(group)}
        </td>
      ))}
    </tr>
  );

  return (
    // Positioned, so that text for screen readers in a cell scrolls with it and does not widen the page.
    <div
      ref={frame}
      className={cn('relative scroll-pl-44 overflow-x-auto rounded-xl border bg-card', className)}
    >
      {isGrid && (
        <p id={helpId} className="sr-only">
          Arrow keys move between the cells. Enter opens one.
        </p>
      )}
      <table
        aria-label={label}
        {...(isGrid && {
          role: 'grid',
          'aria-describedby': helpId,
          onKeyDown: handleKeyDown,
          onFocus: handleFocus,
        })}
        className="w-full border-separate border-spacing-0"
      >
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
