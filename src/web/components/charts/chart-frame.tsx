import { cn } from 'cn';
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';
import type { TooltipContentProps } from 'recharts';
import { ErrorState } from '@/web/components/states';
import { ChartContainer } from '@/web/components/ui/chart';
import { Skeleton } from '@/web/components/ui/skeleton';
import { gridMove } from '@/web/lib/grid-keys';

export interface ChartProps {
  /** Says what the chart shows, for example "Spending by month". */
  label: string;
  formatValue: (value: number) => string;
  /** A shorter format for the value axis. */
  formatTick?: (value: number) => string;
  status?: 'ready' | 'loading' | 'error';
  onRetry?: () => void;
  emptyText?: string;
  /** Sets the height of the drawing. */
  className?: string;
}

export interface ChartTableRow {
  key: string;
  label: string;
  cells: readonly { key: string; text: string; onSelect?: () => void }[];
}

interface ChartFrameProps extends ChartProps {
  isEmpty: boolean;
  chart: ReactElement;
  /** Drawn over the middle of the chart. */
  overlay?: ReactNode;
  legend?: readonly {
    key: string;
    label: string;
    color: string;
    dashed?: boolean;
    note?: string;
  }[];
  headings: readonly string[];
  rows: readonly ChartTableRow[];
}

/** What stands in for a chart that is loading, failed or has nothing to show. */
export function chartPlaceholder({
  label,
  status = 'ready',
  onRetry,
  emptyText = 'Nothing to chart for this period.',
  className,
  isEmpty,
}: Pick<ChartFrameProps, 'label' | 'status' | 'onRetry' | 'emptyText' | 'className' | 'isEmpty'>) {
  if (status === 'error') {
    return <ErrorState title={`${label} could not load`} onRetry={onRetry} />;
  }
  if (status === 'loading') {
    return (
      <div role="status">
        <span className="sr-only">Loading {label}</span>
        <Skeleton className={cn('w-full', className)} />
      </div>
    );
  }
  if (isEmpty) {
    return (
      <p
        className={cn(
          'flex items-center justify-center rounded-lg border border-dashed border-input/60 px-4 text-center text-muted-foreground',
          className,
        )}
      >
        {emptyText}
      </p>
    );
  }
  return null;
}

/**
 * What all charts share: size, states, legend, and the same figures as a table. The drawing is
 * hidden from screen readers, which get the table. Moving to the chart with Tab shows that table on
 * screen, so everything a click on the drawing opens can also be opened from the keyboard. The table is
 * one Tab stop, with the arrow keys between its figures.
 */
export function ChartFrame({
  label,
  status,
  onRetry,
  emptyText,
  className = 'h-56',
  isEmpty,
  chart,
  overlay,
  legend = [],
  headings,
  rows,
}: ChartFrameProps) {
  const placeholder = chartPlaceholder({ label, status, onRetry, emptyText, className, isEmpty });
  if (placeholder) return placeholder;
  return (
    <figure aria-label={label} className="relative flex min-w-0 flex-col gap-3">
      <div aria-hidden className={cn('relative', className)}>
        <ChartContainer config={{}} className="aspect-auto size-full">
          {chart}
        </ChartContainer>
        {overlay}
      </div>
      {legend.length > 0 && (
        <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {legend.map(({ key, label: name, color, dashed, note }) => (
            <li key={key} className="flex min-w-0 items-center gap-1.5">
              <SeriesMark color={color} dashed={dashed} />
              <span className="truncate">{name}</span>
              {note && <span className="font-medium text-foreground">{note}</span>}
            </li>
          ))}
        </ul>
      )}
      <FigureTable {...{ label, headings, rows }} />
    </figure>
  );
}

function FigureTable({
  label,
  headings,
  rows,
}: Pick<ChartFrameProps, 'label' | 'headings' | 'rows'>) {
  const helpId = useId();
  const body = useRef<HTMLTableSectionElement>(null);
  /** The figure that Tab stops at. It stays the same one when others come in front of it. */
  const [active, setActive] = useState({ row: '', column: 0 });
  // Without anything to open there is nothing to move between, and the table itself is the stop.
  const isGrid = rows.some(({ cells }) => cells.some(({ onSelect }) => onSelect));
  const size = { rows: rows.length, columns: rows[0]?.cells.length ?? 0 };
  const place = {
    row: Math.max(
      rows.findIndex(({ key }) => key === active.row),
      0,
    ),
    column: Math.min(active.column, size.columns - 1),
  };

  function handleKeyDown(event: KeyboardEvent) {
    const next = gridMove(event, place, size);
    if (!next) return;
    event.preventDefault();
    const cell = body.current?.querySelectorAll('tr')[next.row]?.querySelectorAll('td')[
      next.column
    ];
    (cell?.querySelector('button') ?? cell)?.focus();
  }

  return (
    <section
      aria-label={`${label}, as a table`}
      // This is how the keyboard reaches the figures.
      tabIndex={isGrid ? undefined : 0}
      className="sr-only rounded-lg bg-popover outline-none focus-within:not-sr-only focus-within:absolute! focus-within:inset-0 focus-within:z-10 focus-within:overflow-auto! focus-within:ring-2 focus-within:ring-ring"
    >
      {isGrid && (
        <p id={helpId} className="sr-only">
          Arrow keys move between the figures. Enter opens one.
        </p>
      )}
      <table
        {...(isGrid && {
          // The section around it has the name.
          role: 'grid',
          'aria-describedby': helpId,
          onKeyDown: handleKeyDown,
        })}
        className="w-full text-xs"
      >
        <thead>
          <tr>
            {headings.map((heading, index) => (
              <th
                // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat; columns do not move
                key={index}
                scope="col"
                className="border-b px-2 py-1.5 text-right first:text-left"
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.map((row, rowIndex) => (
            <tr key={row.key}>
              <th scope="row" className="px-2 py-1 text-left font-normal">
                {row.label}
              </th>
              {row.cells.map(({ key, text, onSelect }, column) => {
                const stop = {
                  tabIndex: rowIndex === place.row && column === place.column ? 0 : -1,
                  onFocus: () => setActive({ row: row.key, column }),
                };
                return (
                  <td
                    key={key}
                    {...(isGrid && !onSelect && stop)}
                    className="px-2 py-1 text-right outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {onSelect ? (
                      <button
                        type="button"
                        {...stop}
                        className="tap-text rounded-sm underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={onSelect}
                      >
                        {text}
                      </button>
                    ) : (
                      text
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SeriesMark({ color, dashed = false }: { color?: string; dashed?: boolean }) {
  return (
    <span
      className={cn('shrink-0', dashed ? 'w-3.5 border-t-2 border-dashed' : 'size-2.5 rounded-xs')}
      style={dashed ? { borderColor: color } : { backgroundColor: color }}
    />
  );
}

/** Builds the tooltip: one line per series, with the figure first in weight. */
export function tooltipContent(formatValue: (value: number) => string) {
  return ({
    active,
    payload,
    label,
  }: Pick<TooltipContentProps, 'active' | 'payload' | 'label'>) => {
    const entries = payload.filter(({ value }) => typeof value === 'number');
    if (!active || entries.length === 0) return null;
    return (
      <div className="min-w-32 space-y-1 rounded-lg border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md">
        {label !== undefined && <div className="font-medium">{label}</div>}
        {entries.map((entry, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat; the order is fixed
          <div key={index} className="flex items-center gap-1.5">
            <SeriesMark
              color={entry.payload?.fill ?? entry.color}
              dashed={Boolean(entry.strokeDasharray)}
            />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="ml-auto pl-3 font-semibold">{formatValue(Number(entry.value))}</span>
          </div>
        ))}
      </div>
    );
  };
}
