import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartTooltip } from '@/web/components/ui/chart';
import { neutralColor, seriesColor, seriesColors } from '@/web/lib/chart-colors';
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
}

const isBlank = (groups: readonly ChartGroup[]) =>
  groups.every(({ values }) => values.every((value) => value === null));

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
) {
  return periods.map((period, index) => ({
    ...period,
    cells: groups.map((group) => {
      const value = group.values[index] ?? null;
      return {
        key: group.key,
        text: value === null ? NO_DATA : formatValue(value),
        onSelect: onSelect && value !== null ? () => onSelect({ period, group }) : undefined,
      };
    }),
  }));
}

const tick = { fill: 'var(--muted-foreground)' };

/** Axes and grid as a list, because Recharts wants them as direct children of the chart. */
const axes = (formatTick: (value: number) => string) => [
  <CartesianGrid key="grid" vertical={false} stroke="var(--border)" />,
  <XAxis
    key="x"
    dataKey="label"
    tick={tick}
    tickLine={false}
    axisLine={false}
    interval="equidistantPreserveStart"
    minTickGap={8}
  />,
  <YAxis
    key="y"
    width="auto"
    tick={tick}
    tickLine={false}
    axisLine={false}
    tickFormatter={formatTick}
  />,
  <ReferenceLine key="zero" y={0} stroke="var(--input)" />,
];

/**
 * Recharts notes the pointer's position one frame late. Clicks wait for the same frame, or a tap
 * would arrive before the chart knows which period is under it.
 */
const clickAnywhere = { throttledEvents: ['mousemove', 'touchmove', 'click'] } as const;

const cursor = { fill: 'var(--muted)', stroke: 'none', opacity: 0.6 };

export interface BarSeriesProps extends ChartProps {
  data: readonly (ChartPeriod & { value: number | null })[];
  /** A stored swatch key. */
  color?: string;
  onSelect?: (period: ChartPeriod) => void;
}

/** One figure over periods, for example spending by month. */
export function BarSeries({ data, color = 'blue', onSelect, ...props }: BarSeriesProps) {
  const { label, formatValue, formatTick = formatValue } = props;
  const group = { key: 'value', label: 'Value', values: data.map(({ value }) => value) };
  const select = onSelect && ((index: number) => data[index] && onSelect(data[index]));
  return (
    <ChartFrame
      {...props}
      isEmpty={isBlank([group])}
      headings={['Period', 'Value']}
      rows={toTable(data, [group], formatValue, onSelect && (({ period }) => onSelect(period)))}
      chart={
        <BarChart
          data={toChartData(data, [group])}
          accessibilityLayer={false}
          className={select && 'cursor-pointer'}
          {...clickAnywhere}
          // The whole column answers, because a small bar is hard to hit.
          onClick={({ activeTooltipIndex }) => {
            if (activeTooltipIndex != null) select?.(Number(activeTooltipIndex));
          }}
        >
          {axes(formatTick)}
          <ChartTooltip cursor={cursor} content={tooltipContent(formatValue)} />
          <Bar
            dataKey="s0"
            name={label}
            fill={seriesColor(color)}
            radius={[4, 4, 0, 0]}
            maxBarSize={32}
            isAnimationActive={false}
          />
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
  onSelect?: (selection: ChartSelection) => void;
}

/** What made up a total over periods, for example spending by category. */
export function StackedBars({
  periods,
  groups,
  topN = TOP_N,
  onSelect,
  ...props
}: StackedBarsProps) {
  const { formatValue, formatTick = formatValue } = props;
  const { shown, other } = foldGroups(groups, topN);
  const stacks = other ? [...shown, other] : shown;
  const colors = seriesColors(shown).set(OTHER_KEY, neutralColor);
  return (
    <ChartFrame
      {...props}
      isEmpty={isBlank(groups)}
      legend={stacks.map(({ key, label }) => ({ key, label, color: colors.get(key) ?? '' }))}
      headings={['Period', ...stacks.map(({ label }) => label)]}
      rows={toTable(periods, stacks, formatValue, onSelect)}
      chart={
        <BarChart data={toChartData(periods, stacks)} stackOffset="sign" accessibilityLayer={false}>
          {axes(formatTick)}
          <ChartTooltip cursor={cursor} content={tooltipContent(formatValue)} />
          {stacks.map((group, index) => (
            <Bar
              key={group.key}
              dataKey={`s${index}`}
              name={group.label}
              stackId="all"
              fill={colors.get(group.key)}
              stroke="var(--card)"
              maxBarSize={32}
              isAnimationActive={false}
              className={onSelect && 'cursor-pointer'}
              onClick={(_, position) => {
                const period = periods[position];
                if (period) onSelect?.({ period, group });
              }}
            />
          ))}
        </BarChart>
      }
    />
  );
}

export interface LineSeriesProps extends ChartProps {
  periods: readonly ChartPeriod[];
  lines: readonly ChartGroup[];
  /** Drawn dashed and in grey, so that it reads as background to the others. */
  comparison?: ChartGroup;
  onSelect?: (period: ChartPeriod) => void;
}

/** Movement over time, for example a balance, or spending so far against last month. */
export function LineSeries({ periods, lines, comparison, onSelect, ...props }: LineSeriesProps) {
  const { formatValue, formatTick = formatValue } = props;
  const all = comparison ? [...lines, comparison] : lines;
  const colors = seriesColors(lines);
  const looks = all.map((line) =>
    line === comparison
      ? { ...line, color: neutralColor, dashed: true }
      : { ...line, color: colors.get(line.key) ?? '', dashed: false },
  );
  return (
    <ChartFrame
      {...props}
      isEmpty={isBlank(all)}
      legend={all.length > 1 ? looks : []}
      headings={['Period', ...all.map(({ label }) => label)]}
      rows={toTable(periods, all, formatValue, onSelect && (({ period }) => onSelect(period)))}
      chart={
        <LineChart
          data={toChartData(periods, all)}
          accessibilityLayer={false}
          className={onSelect && 'cursor-pointer'}
          {...clickAnywhere}
          onClick={({ activeTooltipIndex }) => {
            const period = periods[Number(activeTooltipIndex ?? -1)];
            if (period) onSelect?.(period);
          }}
        >
          {axes(formatTick)}
          <ChartTooltip cursor={{ stroke: 'var(--input)' }} content={tooltipContent(formatValue)} />
          {looks.map(({ key, label, color, dashed }, index) => (
            <Line
              key={key}
              dataKey={`s${index}`}
              name={label}
              stroke={color}
              strokeWidth={2}
              strokeDasharray={dashed ? '5 4' : undefined}
              dot={false}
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
