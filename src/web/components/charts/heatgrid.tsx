import { defaultRangeExtractor, useWindowVirtualizer } from '@tanstack/react-virtual';
import { cn } from 'cn';
import {
  Fragment,
  memo,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RowGap } from '@/web/components/row-gap';
import type { ChartGroup, ChartPeriod } from '@/web/lib/chart-groups';
import { useGridFocus } from '@/web/lib/use-grid-focus';
import { useOnPaper } from '@/web/lib/use-on-paper';
import { type ChartProps, chartPlaceholder } from './chart-frame';
import type { ChartSelection } from './charts';

export interface HeatgridColumn {
  key: string;
  heading: string;
  /** Also runs for the totals row. */
  cell: (group: ChartGroup) => ReactNode;
  /** The cell as text, unless it is as wide for every group. A long grid finds its widest rows by it. */
  text?: (group: ChartGroup) => string;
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

const noColumns: readonly HeatgridColumn[] = [];
/** A grid with more groups than this draws only the rows in view. */
const mostDrawn = 60;
const ROW = 34;

/** By their length only, so more than one: letters are not all as wide as each other. */
const longestTexts = 3;

/**
 * The rows that make the columns of a grid as wide as they are. With these always in the page, no
 * column changes its width while it scrolls. All digits are as wide as each other, so of a period that is
 * the row with the highest or the lowest amount.
 */
function widestRows(groups: readonly ChartGroup[], columns: readonly HeatgridColumn[]): number[] {
  const found = new Set<number>();
  for (const [period] of (groups[0]?.values ?? []).entries()) {
    let [low, high] = [0, 0];
    for (const [index, { values }] of groups.entries()) {
      const value = values[period] ?? 0;
      if (value < (groups[low]?.values[period] ?? 0)) low = index;
      if (value > (groups[high]?.values[period] ?? 0)) high = index;
    }
    found.add(low).add(high);
  }
  const texts = [({ label }: ChartGroup) => label, ...columns.flatMap(({ text }) => text ?? [])];
  for (const textOf of texts) {
    const lengths = groups.map((group, index) => ({ index, length: textOf(group).length }));
    const longest = lengths.sort((a, b) => b.length - a.length).slice(0, longestTexts);
    for (const { index } of longest) found.add(index);
  }
  return [...found];
}

/** How far down the page the rows begin. What is above them can still load, or take another row. */
function useTop(box: RefObject<HTMLElement | null>, isNeeded: boolean): number {
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    if (!isNeeded) return;
    const measure = () => {
      const rows = box.current?.querySelector('tbody');
      if (rows) setTop(Math.round(rows.getBoundingClientRect().top + window.scrollY));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [box, isNeeded]);
  return top;
}

/**
 * Groups against periods, shaded by size, to find the months that stand out. With something to open it
 * is one Tab stop, with the arrow keys between its cells. It scrolls with the page, also when it is so
 * long that it draws only the rows in view.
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
  extraColumns = noColumns,
  formatValue,
  onSelect,
  onSelectGroup,
}: HeatgridProps) {
  const frame = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const keys = useMemo(
    () => [...groups, ...(totals ? [totals] : [])].map(({ key }) => key),
    [groups, totals],
  );
  const grid = useGridFocus(
    keys,
    1 + periods.length + extraColumns.length,
    ({ row, column }) => frame.current?.querySelector(`[data-index="${row}"]`)?.children[column],
  );
  const isOnPaper = useOnPaper();
  const hasMany = groups.length > mostDrawn;
  const isLong = hasMany && !isOnPaper;
  const widest = useMemo(
    () => (isLong ? widestRows(groups, extraColumns) : []),
    [isLong, groups, extraColumns],
  );
  const top = useTop(frame, isLong);
  const virtualizer = useWindowVirtualizer({
    // Also on paper. Else it would have no rows for a moment after that, and the focus would be lost.
    enabled: hasMany,
    count: groups.length,
    estimateSize: () => ROW,
    overscan: 10,
    scrollMargin: top,
    rangeExtractor: (range) => {
      const { row } = grid.place;
      // With the place of the keyboard, which scrolling would lose otherwise.
      const kept = row < groups.length ? [...widest, row] : widest;
      return [...new Set([...defaultRangeExtractor(range), ...kept])].sort((a, b) => a - b);
    },
  });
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
  const largest = useMemo(
    () =>
      groups.reduce(
        (most, { values }) => values.reduce<number>((a, b) => Math.max(a, Math.abs(b ?? 0)), most),
        0,
      ),
    [groups],
  );
  if (placeholder) return placeholder;

  const isGrid = Boolean(onSelect || onSelectGroup);
  const shared = { periods, extraColumns, largest, formatValue, onSelect, onSelectGroup };
  const row = (group: ChartGroup, index: number, isTotal = false) => (
    <HeatRow
      key={group.key}
      ref={isLong && !isTotal ? virtualizer.measureElement : undefined}
      {...{ ...shared, group, index, isGrid, isLong, isTotal }}
      stop={grid.place.row === index ? grid.place.column : null}
    />
  );
  // Drawn the same way in both cases, so that printing makes no row anew, which would lose the focus.
  const drawn = isLong
    ? virtualizer.getVirtualItems()
    : groups.map((_, index) => ({ index, start: top, end: top }));
  let drawnTo = top;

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
          onKeyDown: grid.handleKeyDown,
          onFocus: ({ target }) => {
            const cell = target.closest<HTMLTableCellElement>('th, td');
            const row = cell?.closest('tr')?.dataset.index;
            if (cell && row) grid.setPlace({ row: Number(row), column: cell.cellIndex });
          },
        })}
        aria-rowcount={isLong ? keys.length + 1 : undefined}
        className="w-full border-separate border-spacing-0"
      >
        <thead>
          <tr aria-rowindex={isLong ? 1 : undefined}>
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
          {drawn.map(({ index, start, end }) => {
            const group = groups[index];
            if (!group) return null;
            const gap = start - drawnTo;
            drawnTo = end;
            return (
              <Fragment key={group.key}>
                <RowGap height={gap} />
                {row(group, index)}
              </Fragment>
            );
          })}
          {isLong && <RowGap height={top + virtualizer.getTotalSize() - drawnTo} />}
          {totals && row(totals, groups.length, true)}
        </tbody>
      </table>
    </div>
  );
}

interface HeatRowProps
  extends Pick<HeatgridProps, 'periods' | 'formatValue' | 'onSelect' | 'onSelectGroup'> {
  ref?: Ref<HTMLTableRowElement>;
  group: ChartGroup;
  /** Its place among all rows, drawn or not. */
  index: number;
  isTotal: boolean;
  isGrid: boolean;
  /** Whether some rows are not drawn, so that this one has to say which it is. */
  isLong: boolean;
  /** The column that Tab stops at, when it is in this row. */
  stop: number | null;
  extraColumns: readonly HeatgridColumn[];
  /** The size of the largest amount, for the shade. */
  largest: number;
}

const HeatRow = memo(function HeatRow({
  ref,
  group,
  index: row,
  isTotal,
  isGrid,
  isLong,
  stop,
  periods,
  extraColumns,
  largest,
  formatValue,
  onSelect,
  onSelectGroup,
}: HeatRowProps) {
  /** For the cell of a column, or the button in it. */
  const stopAt = (column: number) => (isGrid ? { tabIndex: stop === column ? 0 : -1 } : {});
  const opens = onSelectGroup && !isTotal && group.values.some((value) => value !== null);
  return (
    <tr
      ref={ref}
      data-index={row}
      aria-rowindex={isLong ? row + 2 : undefined}
      className={cn(isTotal && 'font-semibold *:border-t')}
    >
      <th
        scope="row"
        title={group.label}
        {...(!opens && stopAt(0))}
        className={cn(
          cellLook,
          'sticky left-0 z-10 max-w-36 min-w-36 bg-card px-2.5 text-left font-medium max-sm:py-1 sm:max-w-44 sm:min-w-40',
        )}
      >
        {opens ? (
          <button
            type="button"
            {...stopAt(0)}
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
        const place = stopAt(index + 1);
        const isButton = onSelect && value !== null;
        return (
          <td key={period.key} {...(!isButton && place)} className={cn(cellLook, 'p-px')}>
            <div
              className="flex h-8 min-w-16 rounded-sm"
              style={{ backgroundColor: isTotal ? undefined : heatColor(value, largest) }}
            >
              {isButton ? (
                <button
                  type="button"
                  {...place}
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
          {...stopAt(1 + periods.length + index)}
          className={cn(cellLook, 'px-2.5 text-right')}
        >
          {column.cell(group)}
        </td>
      ))}
    </tr>
  );
});
