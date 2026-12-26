import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  type MouseHandlerDataParam,
  Pie,
  PieChart,
  ReferenceLine,
  usePlotArea,
  useYAxisTicks,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartTooltip } from '@/web/components/ui/chart';
import { neutralColor, type SwatchKey, seriesColor, seriesColors } from '@/web/lib/chart-colors';
import {
  type ChartGroup,
  type ChartPeriod,
  type FoldedGroup,
  foldGroups,
  OTHER_KEY,
} from '@/web/lib/chart-groups';
import { ChartFrame, type ChartProps, tooltipContent } from './chart-frame';

/** Eight colours less one, so that "Everything else" never leaves two series looking alike. */
const TOP_N = 7;
const NO_DATA = 'No data';

/** What was clicked. A group with `members` is "Everything else". */
export interface ChartSelection {
  period: ChartPeriod;
  group: ChartGroup | FoldedGroup;
  /** Set for the totals row of a `Heatgrid`, where `group` is the row and no single group. */
  isTotal?: true;
}

const isBlank = (groups: readonly ChartGroup[]) =>
  groups.every(({ values }) => values.every((value) => value === null));
const isZero = (groups: readonly ChartGroup[]) =>
  groups.every(({ values }) => values.every((value) => !value));

/** Series are drawn under their position, because keys and names may hold any text. */
const toChartData = (periods: readonly ChartPeriod[], groups: readonly ChartGroup[]) =>
  periods.map(({ label }, period) => ({
    label,
    ...Object.fromEntries(groups.map(({ values }, index) => [`s${index}`, values[period] ?? null])),
  }));

function toTable(
  periods: readonly ChartPeriod[],
  groups: readonly ChartGroup[],
  formatValue: (value: number) => string,
  onSelect?: (selection: ChartSelection) => void,
  canSelect: (selection: ChartSelection) => boolean = () => true,
) {
  return periods.map((period, index) => ({
    ...period,
    cells: groups.map((group) => {
      const value = group.values[index] ?? null;
      const selection = { period, group };
      const isOpen = onSelect && value !== null && canSelect(selection);
      return {
        key: group.key,
        text: value === null ? NO_DATA : formatValue(value),
        onSelect: isOpen ? () => onSelect(selection) : undefined,
      };
    }),
  }));
}

const tick = { fill: 'var(--muted-foreground)' };

/** Room for any month or date, and for "Everything else". */
const MAX_TICK_LENGTH = 16;

/**
 * A name of the owner's can be long enough to run under the bars beside its own. The tooltip and the
 * table have all of it.
 */
function shortenTick(label: string): string {
  const characters = [...label];
  if (characters.length <= MAX_TICK_LENGTH) return label;
  return `${characters
    .slice(0, MAX_TICK_LENGTH - 1)
    .join('')
    .trimEnd()}…`;
}

let pen: CanvasRenderingContext2D | null = null;

/** How wide a text is on an axis, in pixels. */
function widthOf(text: string): number {
  pen ??= document.createElement('canvas').getContext('2d');
  // Without a canvas, about as wide as letters are.
  if (!pen) return text.length * 7;
  pen.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  return pen.measureText(text).width;
}

/** Cuts a name down to a width in pixels. */
function cutToWidth(label: string, width: number): string {
  if (widthOf(label) <= width) return label;
  const characters = [...label];
  const cut = () => `${characters.join('').trimEnd()}…`;
  while (characters.length > 1 && widthOf(cut()) > width) characters.pop();
  return cut();
}

/** How a name stands under its bar where it has no room to lie level. */
const SLANT = 60;
const MAX_SLANTED_WIDTH = 90;
const alongAxis = Math.cos((SLANT * Math.PI) / 180);
const belowAxis = Math.sin((SLANT * Math.PI) / 180);

/**
 * The axis under bars that stand for names, such as payees. A name left out could not be guessed from
 * those beside it, as a month can, so each bar keeps its own: level where all fit, or else at a slant.
 */
function NameAxis({ names }: { names: readonly string[] }) {
  const area = usePlotArea();
  const room = (area?.width ?? 0) / Math.max(names.length, 1);
  const isLevel = names.every((name) => widthOf(shortenTick(name)) + 8 <= room);
  // A slanted name reaches to the left, and the first one must not leave the chart.
  const width = Math.min(MAX_SLANTED_WIDTH, ((area?.x ?? 0) + room / 2) / alongAxis);
  const slanted = {
    angle: -SLANT,
    textAnchor: 'end',
    height: Math.ceil(MAX_SLANTED_WIDTH * belowAxis) + 14,
    tickFormatter: (name: string) => cutToWidth(name, width),
  } as const;
  return (
    <XAxis
      dataKey="label"
      tick={tick}
      tickFormatter={shortenTick}
      tickLine={false}
      axisLine={false}
      interval={0}
      {...(!isLevel && slanted)}
    />
  );
}

type AxisFormat = Required<Pick<ChartProps, 'formatValue' | 'formatTick'>>;

/**
 * How to write amounts on the value axis: the short way, unless a step of it has cents. Without them its
 * labels would be wrong, and two could be the same.
 */
function useAxisFormat({ formatValue, formatTick }: AxisFormat) {
  const hasCents = useYAxisTicks()?.some(({ value }) => value % 100 !== 0);
  return hasCents ? formatValue : formatTick;
}

function ValueAxis({ isFlat, ...format }: AxisFormat & { isFlat: boolean }) {
  return (
    <YAxis
      width="auto"
      tick={tick}
      tickLine={false}
      axisLine={false}
      tickFormatter={useAxisFormat(format)}
      // There is nothing between two cents.
      allowDecimals={false}
      // Nothing but zeros has no other amount to name.
      ticks={isFlat ? [0] : undefined}
    />
  );
}

/**
 * Axes and grid as a list, because Recharts wants them as direct children of the chart. With `names`,
 * every bar has its own under it. With `isFlat`, all there is to draw is zero.
 */
const axes = (
  format: AxisFormat,
  { names, isFlat = false }: { names?: readonly string[]; isFlat?: boolean } = {},
) => [
  <CartesianGrid key="grid" vertical={false} stroke="var(--border)" />,
  names ? (
    <NameAxis key="x" names={names} />
  ) : (
    <XAxis
      key="x"
      dataKey="label"
      tick={tick}
      tickFormatter={shortenTick}
      tickLine={false}
      axisLine={false}
      interval="equidistantPreserveStart"
      minTickGap={8}
    />
  ),
  <ValueAxis key="y" isFlat={isFlat} {...format} />,
  <ReferenceLine key="zero" y={0} stroke="var(--input)" />,
];

/**
 * Recharts notes the pointer's position one frame late. Clicks wait for the same frame, or a tap
 * would arrive before the chart knows which period is under it.
 */
const clickAnywhere = { throttledEvents: ['mousemove', 'touchmove', 'click'] } as const;

/**
 * What a press on a drawing does, wherever on a period it lands. The mouse shows a pointer only where
 * that opens something.
 */
function usePeriodPress(
  press: ((index: number) => void) | undefined,
  opens: (at: number) => boolean,
) {
  const [isPointer, setIsPointer] = useState(true);
  if (!press) return {};
  const at = ({ activeTooltipIndex }: MouseHandlerDataParam) => Number(activeTooltipIndex ?? -1);
  return {
    ...clickAnywhere,
    // Over the cursor that Recharts writes on the element itself.
    className: isPointer ? 'cursor-pointer!' : undefined,
    onMouseMove: (state: MouseHandlerDataParam) => setIsPointer(opens(at(state))),
    onClick: (state: MouseHandlerDataParam) => {
      if (opens(at(state))) press(at(state));
    },
  };
}

/** The line of a target. Its label is written like those of the axis. */
function TargetLine({
  target,
  ...format
}: AxisFormat & { target: { label: string; value: number } }) {
  const write = useAxisFormat(format);
  return (
    <ReferenceLine
      y={target.value}
      ifOverflow="extendDomain"
      stroke="var(--foreground)"
      strokeWidth={1.5}
      strokeDasharray="6 4"
      label={{
        value: `${target.label} ${write(target.value)}`,
        position: 'insideBottomRight',
        fill: 'var(--foreground)',
        // An outline in the colour behind the chart, to stay readable across a bar.
        stroke: 'var(--card)',
        strokeWidth: 4,
        paintOrder: 'stroke',
      }}
    />
  );
}

const cursor = { fill: 'var(--muted)', stroke: 'none', opacity: 0.6 };

export interface BarSeriesProps extends ChartProps {
  /**
   * Give bars their stored colour when they stand for categories or tags. Once one has a colour, the
   * others get one from their key. A bar for "Everything else", under `OTHER_KEY`, is grey.
   */
  data: readonly (ChartPeriod & { value: number | null; color?: SwatchKey })[];
  /** For all bars, when none has a colour of its own. */
  color?: SwatchKey;
  /** What the bars stand for: the first heading of the table. */
  heading?: string;
  /** The bars stand for names and not for periods, so that none may go without its label. */
  named?: boolean;
  /** A line to measure the bars against, for example a monthly target. */
  target?: { label: string; value: number };
  onSelect?: (period: ChartPeriod) => void;
  /** Leave out to let every bar be pressed. */
  canSelect?: (period: ChartPeriod) => boolean;
}

/** One figure over periods or categories, for example spending by month. */
export function BarSeries({
  data,
  color = 'blue',
  heading = 'Period',
  named = false,
  target,
  onSelect,
  canSelect = () => true,
  ...props
}: BarSeriesProps) {
  const { label, formatValue, formatTick = formatValue } = props;
  const group = { key: 'value', label: 'Value', values: data.map(({ value }) => value) };
  const press = usePeriodPress(
    onSelect &&
      ((index) => {
        const bar = data[index];
        if (bar) onSelect(bar);
      }),
    (index) => {
      const bar = data[index];
      // A period without a value has no button in the table either.
      return bar !== undefined && bar.value !== null && canSelect(bar);
    },
  );
  // Bars that stand for categories are told apart by colour, stored or not. They also get a legend,
  // because the axis drops names that do not fit.
  const ownColors = data.some((bar) => bar.color)
    ? seriesColors(data.filter(({ key }) => key !== OTHER_KEY))
    : undefined;
  const colors = data.map(({ key }) =>
    key === OTHER_KEY ? neutralColor : (ownColors?.get(key) ?? seriesColor(color)),
  );
  const legend = ownColors
    ? data.map(({ key, label: name }, index) => ({ key, label: name, color: colors[index] ?? '' }))
    : undefined;
  return (
    <ChartFrame
      {...props}
      opens={onSelect !== undefined}
      // With a target, months of nothing still say how far it is.
      isEmpty={isBlank([group]) || (isZero([group]) && !target?.value)}
      legend={legend}
      headings={[heading, 'Value']}
      rows={[
        ...toTable(
          data,
          [group],
          formatValue,
          onSelect && (({ period }) => onSelect(period)),
          ({ period }) => canSelect(period),
        ),
        ...(target
          ? [
              {
                key: 'target-line',
                label: target.label,
                cells: [{ key: 'value', text: formatValue(target.value) }],
              },
            ]
          : []),
      ]}
      chart={
        <BarChart
          data={toChartData(data, [group]).map((bar, index) => ({
            ...bar,
            fill: colors[index],
          }))}
          // The label of the target stands on its line, which may be the top of the chart.
          margin={{ top: target ? 20 : 5, right: 5, bottom: 5, left: 5 }}
          accessibilityLayer={false}
          // The whole column answers, because a small bar is hard to hit.
          {...press}
        >
          {axes(
            { formatValue, formatTick },
            { names: named && !legend ? data.map((bar) => bar.label) : undefined },
          )}
          <ChartTooltip cursor={cursor} content={tooltipContent(formatValue)} />
          <Bar
            dataKey="s0"
            name={label}
            radius={[4, 4, 0, 0]}
            maxBarSize={32}
            isAnimationActive={false}
          />
          {target && <TargetLine target={target} {...{ formatValue, formatTick }} />}
        </BarChart>
      }
    />
  );
}

export interface StackedBarsProps extends ChartProps {
  periods: readonly ChartPeriod[];
  groups: readonly ChartGroup[];
  /** How many groups to show before the rest become "Everything else". */
  topN?: number;
  /**
   * `grouped` puts the bars side by side, to compare a few groups such as this year and last. It
   * shows every group in the order given.
   */
  layout?: 'stacked' | 'grouped';
  /** For `grouped`: one more bar beside the others, in grey, so that it reads as background to them. */
  comparison?: ChartGroup;
  /** What the periods are: the first heading of the table. */
  heading?: string;
  /** The periods stand for names and not for periods, so that none may go without its label. */
  named?: boolean;
  onSelect?: (selection: ChartSelection) => void;
  /** Leaves out the button of a figure in the table with nothing behind it. */
  canSelect?: (selection: ChartSelection) => boolean;
}

/** What made up a total over periods, for example spending by category. */
export function StackedBars({
  periods,
  groups,
  topN = TOP_N,
  layout = 'stacked',
  comparison,
  heading = 'Period',
  named = false,
  onSelect,
  canSelect,
  ...props
}: StackedBarsProps) {
  const { formatValue, formatTick = formatValue } = props;
  const stacked = layout === 'stacked';
  const { shown, other } = stacked ? foldGroups(groups, topN) : { shown: groups };
  const last = stacked ? other : comparison;
  const stacks = last ? [...shown, last] : shown;
  const colors = seriesColors(shown).set(last?.key ?? OTHER_KEY, neutralColor);
  const rows = toTable(periods, stacks, formatValue, onSelect, canSelect);
  return (
    <ChartFrame
      {...props}
      opens={onSelect !== undefined}
      isEmpty={isZero(stacks)}
      legend={stacks.map(({ key, label }) => ({ key, label, color: colors.get(key) ?? '' }))}
      headings={[heading, ...stacks.map(({ label }) => label)]}
      rows={rows}
      chart={
        <BarChart data={toChartData(periods, stacks)} stackOffset="sign" accessibilityLayer={false}>
          {axes(
            { formatValue, formatTick },
            { names: named ? periods.map((period) => period.label) : undefined },
          )}
          <ChartTooltip cursor={cursor} content={tooltipContent(formatValue)} />
          {stacks.map((group, index) => (
            <Bar
              key={group.key}
              dataKey={`s${index}`}
              name={group.label}
              stackId={stacked ? 'all' : undefined}
              radius={stacked ? 0 : [4, 4, 0, 0]}
              fill={colors.get(group.key)}
              stroke="var(--card)"
              maxBarSize={32}
              isAnimationActive={false}
              className={onSelect && 'cursor-pointer'}
              onClick={(_, position) => rows[position]?.cells[index]?.onSelect?.()}
            />
          ))}
        </BarChart>
      }
    />
  );
}

/** A point between two gaps has no line to show it, so it gets a dot. */
const isolatedDot =
  (values: ChartGroup['values'], color: string) =>
  ({ cx, cy, index = 0 }: { cx?: number; cy?: number; index?: number }) => {
    const known = [index - 1, index, index + 1].map((at) => (values[at] ?? null) !== null);
    const isolated = known[1] && !known[0] && !known[2];
    return isolated ? <circle key={index} cx={cx} cy={cy} r={3} fill={color} /> : <g key={index} />;
  };

export interface LineSeriesProps extends ChartProps {
  periods: readonly ChartPeriod[];
  lines: readonly ChartGroup[];
  /** Drawn dashed and in grey, so that it reads as background to the others. */
  comparison?: ChartGroup;
  /** Nothing but zeros is nothing to chart, as for amounts spent. A balance of zero is still one. */
  isZeroEmpty?: boolean;
  /** A figure in the table also says which line it is of. A click on the drawing is on none. */
  onSelect?: (period: ChartPeriod, line?: ChartGroup) => void;
  /**
   * Leaves out the button of a figure in the table with nothing behind it. A click on a period with no
   * button at all does nothing.
   */
  canSelect?: (period: ChartPeriod, line: ChartGroup) => boolean;
}

/** Movement over time, for example a balance, or spending so far against last month. */
export function LineSeries({
  periods,
  lines,
  comparison,
  isZeroEmpty = false,
  onSelect,
  canSelect,
  ...props
}: LineSeriesProps) {
  const { formatValue, formatTick = formatValue } = props;
  const all = comparison ? [...lines, comparison] : lines;
  const colors = seriesColors(lines);
  const looks = all.map((line) =>
    line === comparison
      ? { ...line, color: neutralColor, dashed: true }
      : { ...line, color: colors.get(line.key) ?? '', dashed: false },
  );
  const rows = toTable(
    periods,
    all,
    formatValue,
    onSelect && (({ period, group }) => onSelect(period, group)),
    canSelect && (({ period, group }) => canSelect(period, group)),
  );
  const press = usePeriodPress(
    onSelect &&
      ((index) => {
        const period = periods[index];
        if (period) onSelect(period);
      }),
    // Only what the table has a button for, on one of the lines.
    (index) => rows[index]?.cells.some((cell) => cell.onSelect) ?? false,
  );
  return (
    <ChartFrame
      {...props}
      opens={onSelect !== undefined}
      isEmpty={isZeroEmpty ? isZero(all) : isBlank(all)}
      legend={all.length > 1 ? looks : []}
      headings={['Period', ...all.map(({ label }) => label)]}
      rows={rows}
      chart={
        <LineChart data={toChartData(periods, all)} accessibilityLayer={false} {...press}>
          {axes({ formatValue, formatTick }, { isFlat: isZero(all) })}
          <ChartTooltip cursor={{ stroke: 'var(--input)' }} content={tooltipContent(formatValue)} />
          {looks.map(({ key, label, color, dashed, values }, index) => (
            <Line
              key={key}
              dataKey={`s${index}`}
              name={label}
              stroke={color}
              strokeWidth={2}
              strokeDasharray={dashed ? '5 4' : undefined}
              dot={isolatedDot(values, color)}
              activeDot={{ r: 4, stroke: 'var(--card)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      }
    />
  );
}

export interface DonutSlice extends Omit<ChartGroup, 'values'> {
  value: number;
}

export interface DonutProps extends ChartProps {
  slices: readonly DonutSlice[];
  centerLabel: string;
  centerValue: string;
  topN?: number;
  onSelect?: (group: ChartGroup | FoldedGroup) => void;
}

const share = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });

/** Shares of one total. A slice of zero or less has no share, and is only listed in the table. */
export function Donut({
  slices,
  centerLabel,
  centerValue,
  topN = TOP_N,
  onSelect,
  ...props
}: DonutProps) {
  const { formatValue } = props;
  const groups = slices.map(({ value, ...slice }) => ({ ...slice, value, values: [value] }));
  const { shown, other } = foldGroups(
    groups.filter(({ value }) => value > 0),
    topN,
  );
  const colors = seriesColors(shown).set(OTHER_KEY, neutralColor);
  const ring = (other ? [...shown, other] : shown).map((group) => ({
    group,
    name: group.label,
    value: group.values[0] ?? 0,
    fill: colors.get(group.key) ?? '',
  }));
  const total = ring.reduce((sum, { value }) => sum + value, 0);
  const listed = [
    ...ring.map(({ group, value }) => ({ group, value, part: share.format(value / total) })),
    ...groups
      .filter(({ value }) => value <= 0)
      .map((group) => ({ group, value: group.value, part: '–' })),
  ];
  return (
    <ChartFrame
      {...props}
      opens={onSelect !== undefined}
      isEmpty={ring.length === 0}
      legend={ring.map(({ group: { key, label }, value, fill }) => ({
        key,
        label,
        color: fill,
        note: share.format(value / total),
      }))}
      headings={['Name', 'Value', 'Share']}
      rows={listed.map(({ group, value, part }) => ({
        key: group.key,
        label: group.label,
        cells: [
          {
            key: 'value',
            text: formatValue(value),
            onSelect: onSelect && (() => onSelect(group)),
          },
          { key: 'share', text: part },
        ],
      }))}
      overlay={
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xs text-muted-foreground">{centerLabel}</span>
          <span className="text-lg font-semibold proportional-nums">{centerValue}</span>
        </div>
      }
      chart={
        <PieChart accessibilityLayer={false}>
          <ChartTooltip content={tooltipContent(formatValue)} />
          <Pie
            data={ring}
            dataKey="value"
            nameKey="name"
            innerRadius="68%"
            outerRadius="98%"
            startAngle={90}
            endAngle={-270}
            stroke="var(--card)"
            strokeWidth={2}
            isAnimationActive={false}
            className={onSelect && 'cursor-pointer'}
            onClick={(_, index) => ring[index] && onSelect?.(ring[index].group)}
          />
        </PieChart>
      }
    />
  );
}
