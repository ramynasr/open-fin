import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { cn } from 'cn';
import { ChevronRight } from 'lucide-react';
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { periodRange } from '@/shared/dates';
import { type Currency, formatMoney } from '@/shared/money';
import { averageOfRow, fullPeriods, type PeriodSpan } from '@/shared/report-table';
import type { Drill, Figure, Report, ReportGroup } from '@/shared/reports';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import { type GridPlace, gridMove } from '@/web/lib/grid-keys';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { LeftOutMark } from './left-out';
import type { FigureProps } from './report-chart';
import { dayOf, groupingLabels, periodLabel, spanLabel, typeLabels } from './report-search';
import { TrendBars } from './trend-bars';

const ROW = 36;
const TREND = 88;
/** The columns before the periods: name, total, average and trend. */
const FIXED = 4;

/** The lowest and the highest of some amounts. Zero counts as one of them. */
type Extent = readonly [low: number, high: number];
const nothing: Extent = [0, 0];
const extentOf = (amounts: Iterable<number>): Extent => {
  let [low, high] = nothing;
  for (const amount of amounts) {
    if (amount < low) low = amount;
    if (amount > high) high = amount;
  }
  return [low, high];
};
/**
 * Wide enough for the longest of some figures: an amount is never cut short. That is the lowest or the
 * highest, as an amount closer to zero has no more digits.
 */
const widthOf = (extents: Extent[], format: (amount: number) => string) =>
  extentOf(extents.flat()).reduce(
    (width, amount) => Math.max(width, format(amount).length * 7.5 + 22),
    84,
  );

/**
 * A row as numbers. There can be thousands, with a hundred periods each, so amounts become text and
 * get something to open only in the rows that are drawn.
 */
interface MatrixRow {
  key: string;
  name: string;
  depth: number;
  canOpen: boolean;
  leftOut?: number;
  colour?: ReportGroup['colour'];
  total: Figure;
  average: { amount: number; count: number } | null;
  periods: readonly (Figure | null)[];
  amountOf: (figure: Figure) => number;
  /** What its figures open, but for the period. */
  drill: Omit<Drill, 'currency'>;
  /** Of the total and the average, and of the periods. */
  extents: { figures: Extent; periods: Extent };
}

/** One figure as text, and what pressing it opens. */
interface Cell {
  text: string;
  drill?: Drill;
}
const noFigure: Cell = { text: '–' };

/** Every group against every period, with totals and averages. Each figure opens its lines. */
export function ReportMatrix({ report, section, onDrill }: FigureProps) {
  const isHidden = useAmountsHidden();
  const isNarrow = useMediaQuery('(width < 40rem)');
  const frame = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const shouldFocus = useRef(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState({ row: '', column: 0 });
  const { currency, groups } = section;
  const day = dayOf(report);
  const span = useMemo(() => fullPeriods(report, day, report.since ?? null), [report, day]);

  /** Gives the row of a group, which stays the same one when others open. */
  const rowOf = useMemo(() => {
    const made = new Map<ReportGroup, MatrixRow>();
    return (group: ReportGroup, depth: number): MatrixRow => {
      const { key, name, colour, children, periods } = group;
      const known = made.get(group);
      if (known) return known;
      const row = toRow(
        {
          key,
          name,
          colour,
          depth,
          canOpen: children.length > 0,
          drill: { group: { keys: [key] } },
        },
        { total: group, periods },
        { report, span },
      );
      made.set(group, row);
      return row;
    };
  }, [report, span]);
  const rows = useMemo(() => {
    const rowsIn = (groups: readonly ReportGroup[], depth: number): MatrixRow[] =>
      groups.flatMap((group) => [
        rowOf(group, depth),
        ...(opened.has(group.key) ? rowsIn(group.children, depth + 1) : []),
      ]);
    return rowsIn(groups, 0);
  }, [groups, opened, rowOf]);
  const foot = useMemo(() => {
    const last = { depth: 0, canOpen: false };
    const isApart = report.type === 'spending' && report.refunds === 'separate';
    const refunds = {
      ...last,
      key: 'refunds-row',
      name: 'Refunds',
      drill: { part: 'refunds' as const },
      amountOf: (figure: Figure) => figure.refunds,
    };
    const total = { ...last, key: 'total-row', name: 'Total', drill: {} };
    return [...(isApart ? [refunds] : []), total].map((row) =>
      toRow(row, section, { report, span }),
    );
  }, [report, section, span]);

  const all = useMemo(() => [...rows, ...foot], [rows, foot]);
  const places = useMemo(() => new Map(all.map(({ key }, index) => [key, index])), [all]);
  const activeRow = places.get(active.row) ?? 0;
  const columnCount = FIXED + report.periods.length;
  const activeColumn = Math.min(active.column, columnCount - 1);
  const nameWidth = isNarrow ? 128 : 208;
  const canOpen = groups.some(({ children }) => children.length > 0);
  const [figureWidth, periodWidth] = useMemo(() => {
    const format = (amount: number) => textOf(amount, currency, isHidden);
    return [
      widthOf(
        all.map(({ extents }) => extents.figures),
        format,
      ),
      widthOf(
        all.map(({ extents }) => extents.periods),
        format,
      ),
    ];
  }, [all, currency, isHidden]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => frame.current,
    estimateSize: () => ROW,
    getItemKey: useCallback((index: number) => rows[index]?.key ?? index, [rows]),
    overscan: 8,
    // The heading and the totals cover this much of the frame.
    scrollPaddingStart: ROW,
    scrollPaddingEnd: ROW * (1 + foot.length),
    // The row with the focus is always drawn, or scrolling would lose the place of the keyboard.
    rangeExtractor: (range) => {
      const drawn = defaultRangeExtractor(range);
      if (activeRow >= rows.length || drawn.includes(activeRow)) return drawn;
      return [...drawn, activeRow].sort((a, b) => a - b);
    },
  });

  useLayoutEffect(() => {
    if (!shouldFocus.current) return;
    const place = `[data-row="${active.row}"] [data-column="${active.column}"]`;
    const cell = table.current?.querySelector<HTMLElement>(place);
    if (!cell) return;
    shouldFocus.current = false;
    (cell.querySelector('button') ?? cell).focus();
  });

  function moveTo({ row, column }: GridPlace) {
    const target = all[row];
    if (!target) return;
    setActive({ row: target.key, column });
    if (row < rows.length) virtualizer.scrollToIndex(row);
    shouldFocus.current = true;
  }

  function handleKeyDown(event: KeyboardEvent) {
    const place = { row: activeRow, column: activeColumn };
    const next = gridMove(event, place, { rows: all.length, columns: columnCount });
    if (!next) return;
    event.preventDefault();
    moveTo(next);
  }

  const toggle = useCallback((key: string) => {
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  // The page makes a new function each time, which would draw every row again.
  const drillRef = useRef(onDrill);
  useLayoutEffect(() => {
    drillRef.current = onDrill;
  });
  const open = useCallback((drill: Drill) => drillRef.current(drill), []);
  const shared = {
    currency,
    isHidden,
    periods: report.periods,
    averageOver: span?.key,
    hasArrows: canOpen,
    onOpen: open,
    onToggle: toggle,
  };
  const columnOf = (key: string) => (all[activeRow]?.key === key ? activeColumn : null);

  const headings = ['Total', 'Average', 'Trend', ...report.periods.map(periodLabel)];
  const label = `${typeLabels[report.type]} by ${groupingLabels[report.by].toLowerCase()} per ${report.bucket}, ${currency}`;
  let drawnTo = 0;
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl border bg-card">
        <div
          ref={frame}
          className="relative isolate max-h-[70dvh] overflow-auto overscroll-x-contain"
          // Keeps a cell that gets the focus clear of what stays in place around it.
          style={{ scrollPaddingLeft: nameWidth, scrollPaddingTop: ROW }}
        >
          <table
            ref={table}
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: arrow keys move from cell to cell
            role="grid"
            aria-label={label}
            aria-rowcount={all.length + 1}
            className="table-fixed border-separate border-spacing-0 text-xs"
            style={{
              width: nameWidth + figureWidth * 2 + TREND + periodWidth * report.periods.length,
              minWidth: '100%',
            }}
            onKeyDown={handleKeyDown}
            onFocus={({ target }) => {
              const row = target.closest<HTMLElement>('[data-row]')?.dataset.row;
              const column = target.closest<HTMLElement>('[data-column]')?.dataset.column;
              if (row && column) setActive({ row, column: Number(column) });
            }}
          >
            <colgroup>
              <col style={{ width: nameWidth }} />
              <col span={2} style={{ width: figureWidth }} />
              <col style={{ width: TREND }} />
              <col span={report.periods.length} style={{ width: periodWidth }} />
            </colgroup>
            <thead>
              <tr aria-rowindex={1}>
                <th
                  scope="col"
                  className="sticky top-0 left-0 z-30 border-b bg-card px-2.5 text-left font-medium text-muted-foreground"
                  style={{ height: ROW }}
                >
                  {groupingLabels[report.by]}
                </th>
                {headings.map((heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className={cn(
                      'sticky top-0 z-10 border-b bg-card px-2.5 font-medium whitespace-nowrap text-muted-foreground',
                      heading === 'Trend' ? 'text-left' : 'text-right',
                    )}
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {virtualizer.getVirtualItems().map(({ index, start, end }) => {
                const row = rows[index];
                if (!row) return null;
                const gap = start - drawnTo;
                drawnTo = end;
                return (
                  <Fragment key={row.key}>
                    <Spacer height={gap} />
                    <Row
                      {...shared}
                      row={row}
                      position={index + 2}
                      isOpen={opened.has(row.key)}
                      stop={columnOf(row.key)}
                    />
                  </Fragment>
                );
              })}
              <Spacer height={virtualizer.getTotalSize() - drawnTo} />
            </tbody>
            <tfoot>
              {foot.map((row, index) => (
                <Row
                  key={row.key}
                  {...shared}
                  row={row}
                  position={rows.length + index + 2}
                  isOpen={false}
                  stop={columnOf(row.key)}
                  bottom={(foot.length - 1 - index) * ROW}
                />
              ))}
            </tfoot>
          </table>
        </div>
      </div>
      <MatrixNotes report={report} span={span} />
    </div>
  );
}

const textOf = (amount: number, currency: Currency, isHidden: boolean) =>
  isHidden ? hiddenAmount : formatMoney(amount, currency);

type RowLook = Pick<MatrixRow, 'key' | 'name' | 'depth' | 'canOpen' | 'colour' | 'drill'> &
  Partial<Pick<MatrixRow, 'amountOf'>>;

function toRow(
  { amountOf = ({ amount }) => amount, ...look }: RowLook,
  { total, periods }: Pick<MatrixRow, 'total' | 'periods'>,
  { report, span }: { report: Report; span: PeriodSpan | null },
): MatrixRow {
  const average = span && averageOfRow(periods, report.periods, span, amountOf);
  return {
    ...look,
    total,
    average,
    periods,
    amountOf,
    leftOut: look.drill.part === 'refunds' ? total.leftOutRefunds : total.leftOut,
    extents: {
      figures: extentOf([amountOf(total), average?.amount ?? 0]),
      periods: extentOf(periods.map((figure) => (figure ? amountOf(figure) : 0))),
    },
  };
}

/** What the averages cover, and how lines with several tags count. */
export function MatrixNotes({ report, span }: { report: Report; span: PeriodSpan | null }) {
  const { type, by, bucket, periods, since } = report;
  // Only worth a word when it takes a period out of the averages.
  const isPartly = since && periods[0] && since > periodRange(periods[0]).from;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        {span
          ? `Averages are over ${span.count === 1 ? `one full ${bucket}` : `${span.count} full ${bucket}s`}: ${spanLabel(span.key)}. A ${bucket} still in progress, or cut short by the dates, is not in them.`
          : `There are no averages, because these dates do not cover a full ${bucket} of records.`}
        {isPartly && ` The records begin on ${formatDate(since)}.`}
      </p>
      {by === 'tag' && type !== 'net' && (
        <p>A line with several tags is listed under each of them, but counts once in the total.</p>
      )}
    </div>
  );
}

interface RowProps {
  row: MatrixRow;
  currency: Currency;
  isHidden: boolean;
  periods: readonly string[];
  /** The periods that the average is of. */
  averageOver?: string;
  /** Whether any name has an arrow, for the others to stay in line with. */
  hasArrows: boolean;
  position: number;
  isOpen: boolean;
  /** The column that Tab stops at, when it is in this row. */
  stop: number | null;
  /** For a row of totals: how far above the edge of the frame it stays. */
  bottom?: number;
  onOpen: (drill: Drill) => void;
  onToggle: (key: string) => void;
}

const buttonLook =
  'w-full truncate rounded-sm px-1.5 py-1 text-right underline decoration-input underline-offset-3 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

const Row = memo(function Row(props: RowProps) {
  const { row, currency, isHidden, periods, averageOver, hasArrows, position } = props;
  const { isOpen, stop, bottom, onOpen, onToggle } = props;
  const { amountOf } = row;
  const isApart = row.drill.part === 'refunds';
  const toCell = (amount: number, count: number, period?: string): Cell => ({
    text: textOf(amount, currency, isHidden),
    // There is nothing to open behind a figure without lines.
    drill:
      (isApart ? amount : count) > 0
        ? { currency, ...row.drill, ...(period && { period }) }
        : undefined,
  });
  const values = row.periods.map((figure) => figure && amountOf(figure));
  const isTotal = bottom !== undefined;
  const look = cn(
    'h-9 border-border/60 p-0 group-hover/row:bg-muted',
    isTotal ? 'sticky z-10 border-t bg-card font-semibold' : 'border-b bg-card',
  );
  const tabIndex = (column: number) => (stop === column ? 0 : -1);

  const cell = (column: number, heading: string, { text, drill }: Cell) => (
    <td
      key={column}
      data-column={column}
      tabIndex={drill ? undefined : tabIndex(column)}
      className={cn(
        look,
        'px-1 text-right outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
      )}
      style={{ bottom }}
    >
      {drill ? (
        <button
          type="button"
          tabIndex={tabIndex(column)}
          aria-label={`${row.name}, ${heading}: ${text === hiddenAmount ? 'amount hidden' : text}`}
          className={buttonLook}
          onClick={() => onOpen(drill)}
        >
          {text}
        </button>
      ) : (
        <span className="px-1.5">{text}</span>
      )}
    </td>
  );
  const name: ReactNode = (
    <>
      <span className="truncate">{row.name}</span>
      <LeftOutMark count={row.leftOut} />
    </>
  );

  return (
    <tr data-row={row.key} aria-rowindex={position} className="group/row">
      <th
        scope="row"
        data-column={0}
        tabIndex={row.canOpen ? undefined : tabIndex(0)}
        title={row.name}
        className={cn(
          look,
          'sticky left-0 z-20 border-r text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          isTotal && 'font-semibold',
          row.depth > 0 && 'font-normal',
        )}
        style={{ bottom, paddingLeft: (hasArrows ? 4 : 10) + row.depth * 14 }}
      >
        {row.canOpen ? (
          <button
            type="button"
            tabIndex={tabIndex(0)}
            aria-expanded={isOpen}
            className="flex max-w-full items-center gap-1 rounded-sm py-1 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onToggle(row.key)}
          >
            <ChevronRight
              aria-hidden
              className={cn('size-3.5 shrink-0 transition-transform', isOpen && 'rotate-90')}
            />
            {name}
          </button>
        ) : (
          <span className={cn('flex items-center', hasArrows && 'pl-4.5')}>{name}</span>
        )}
      </th>
      {cell(1, 'total', toCell(amountOf(row.total), row.total.count))}
      {cell(
        2,
        'average',
        row.average ? toCell(row.average.amount, row.average.count, averageOver) : noFigure,
      )}
      <td
        data-column={3}
        tabIndex={tabIndex(3)}
        className={cn(
          look,
          'px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        )}
        style={{ bottom }}
      >
        <TrendBars values={values} color={row.colour ?? undefined} />
        <span className="sr-only">{highest(values, periods)}</span>
      </td>
      {row.periods.map((figure, index) =>
        cell(
          FIXED + index,
          periodLabel(periods[index] ?? ''),
          figure ? toCell(amountOf(figure), figure.count, periods[index]) : noFigure,
        ),
      )}
    </tr>
  );
});

/** What the small bars show at a glance, in words. */
function highest(values: readonly (number | null)[], periods: readonly string[]): string {
  const top = Math.max(...values.map((value) => value ?? 0));
  return top > 0
    ? `Highest in ${periodLabel(periods[values.indexOf(top)] ?? '')}`
    : 'No high point';
}

/** Stands in for rows that are not drawn. */
function Spacer({ height }: { height: number }) {
  if (height <= 0) return null;
  return (
    <tr aria-hidden>
      <td style={{ height, padding: 0 }} />
    </tr>
  );
}
