import { cn } from 'cn';
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { neutralColor, type SwatchKey, seriesColors } from '@/web/lib/chart-colors';
import { OTHER_KEY } from '@/web/lib/chart-groups';
import { type ChartProps, chartPlaceholder } from './chart-frame';

export interface FlowEnd {
  key: string;
  label: string;
  /** Above zero. */
  value: number;
  /** The stored colour. Without one, the colour follows from `key`. */
  color?: SwatchKey;
  /** What makes both sides equal, such as "Left over". It is pale, and opens nothing. */
  isRest?: boolean;
}
type Side = 'from' | 'to';

interface FlowProps extends Omit<ChartProps, 'formatTick' | 'className'> {
  /** Both sides have to add up to the same. */
  from: readonly FlowEnd[];
  to: readonly FlowEnd[];
  headings: Record<Side, string>;
  /** Beside the figure, for example its share. */
  note?: (end: FlowEnd) => string | undefined;
  onSelect?: (end: FlowEnd, side: Side) => void;
}

interface FlowSizes {
  /** The height of everything together, in pixels. */
  band: number;
  /** The least height for a label. */
  slot: number;
}

interface PlacedEnd {
  /** The room for the label. */
  top: number;
  room: number;
  /** Its band: the height, and where it is at its own end and in the middle. */
  size: number;
  y: number;
  middle: number;
}

/**
 * Where everything goes, in pixels. All bands meet in the middle without gaps. At its own end each has
 * the room its label needs, so that the names of small ones do not overlap.
 */
export function flowLayout(
  from: readonly { value: number }[],
  to: readonly { value: number }[],
  { band, slot }: FlowSizes,
) {
  const rooms = (ends: typeof from) => {
    const total = ends.reduce((sum, { value }) => sum + value, 0);
    const sizes = ends.map(({ value }) => (total > 0 ? (value / total) * band : 0));
    return sizes.map((size) => ({ size, room: Math.max(slot, size + gap) }));
  };
  const sides = [rooms(from), rooms(to)];
  const heights = sides.map((side) => side.reduce((sum, { room }) => sum + room, 0));
  const height = Math.max(band, ...heights);
  const start = (height - band) / 2;
  const [left = [], right = []] = sides.map((side, index): PlacedEnd[] => {
    let top = (height - (heights[index] ?? 0)) / 2;
    let middle = start;
    return side.map(({ size, room }) => {
      const end = { top, room, size, y: top + (room - size) / 2, middle };
      top += room;
      middle += size;
      return end;
    });
  });
  return { height, middle: start, from: left, to: right };
}
const gap = 6;
const sizes: FlowSizes = { band: 240, slot: 40 };

/** A band from its own end, at `x`, to the middle. A thin one is still a line. */
function bandPath({ y, middle, size }: PlacedEnd, x: number, center: number) {
  const height = Math.max(size, 1);
  const bend = (x + center) / 2;
  return [
    `M${x},${y} C${bend},${y} ${bend},${middle} ${center},${middle}`,
    `V${middle + height}`,
    `C${bend},${middle + height} ${bend},${y + height} ${x},${y + height} Z`,
  ].join(' ');
}

/**
 * What comes in on the left and where it goes on the right, as bands whose height is their share. The
 * labels are lists of buttons, so the drawing between them needs no table for screen readers. Each list
 * is one Tab stop, with the arrow keys between its buttons.
 */
export function Flow({
  label,
  status,
  onRetry,
  emptyText,
  from,
  to,
  headings,
  formatValue,
  note,
  onSelect,
}: FlowProps) {
  const isEmpty = from.length === 0 || to.length === 0;
  const placeholder = chartPlaceholder({
    label,
    status,
    onRetry,
    emptyText,
    isEmpty,
    className: 'h-56',
  });
  if (placeholder) return placeholder;

  const layout = flowLayout(from, to, sizes);
  const sides = { from, to };
  const colorsOf = (ends: readonly FlowEnd[]) =>
    seriesColors(ends.filter(({ key, isRest }) => !isRest && key !== OTHER_KEY));
  const colors = { from: colorsOf(from), to: colorsOf(to) };
  const colorOf = (side: Side, { key }: FlowEnd) => colors[side].get(key) ?? neutralColor;

  const list = (side: Side) => (
    <FlowList
      side={side}
      heading={headings[side]}
      ends={sides[side]}
      places={layout[side]}
      {...{ formatValue, note, onSelect }}
    />
  );

  return (
    <figure aria-label={label} data-opens={onSelect && ''} className="min-w-0">
      <div
        aria-hidden
        className="mb-2 flex justify-between px-1 text-xs font-medium text-muted-foreground"
      >
        <span>{headings.from}</span>
        <span>{headings.to}</span>
      </div>
      <div
        className="grid grid-cols-[minmax(7rem,1fr)_minmax(0,3fr)_minmax(7rem,1fr)] gap-1"
        style={{ height: layout.height }}
      >
        {list('from')}
        <svg
          aria-hidden
          viewBox={`0 0 100 ${layout.height}`}
          preserveAspectRatio="none"
          className="size-full"
        >
          {(['from', 'to'] as const).flatMap((side) =>
            sides[side].map((end, index) => {
              const place = layout[side][index] as PlacedEnd;
              const [x, center] = side === 'from' ? [0, 49] : [100, 51];
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: the label beside it is the button
                <g
                  key={`${side}-${end.key}`}
                  fill={colorOf(side, end)}
                  className={cn(onSelect && !end.isRest && 'cursor-pointer hover:opacity-80')}
                  onClick={() => !end.isRest && onSelect?.(end, side)}
                >
                  <path d={bandPath(place, x, center)} fillOpacity={end.isRest ? 0.15 : 0.45} />
                  <rect
                    x={side === 'from' ? 0 : 98.5}
                    y={place.y}
                    width={1.5}
                    height={Math.max(place.size, 1)}
                  />
                </g>
              );
            }),
          )}
          <rect
            x={49}
            y={layout.middle}
            width={2}
            height={sizes.band}
            className="fill-muted-foreground"
          />
        </svg>
        {list('to')}
      </div>
    </figure>
  );
}

interface FlowListProps extends Pick<FlowProps, 'formatValue' | 'note' | 'onSelect'> {
  side: Side;
  heading: string;
  ends: readonly FlowEnd[];
  places: readonly PlacedEnd[];
}

/** The labels of one side. */
function FlowList({ side, heading, ends, places, formatValue, note, onSelect }: FlowListProps) {
  const list = useRef<HTMLUListElement>(null);
  const helpId = useId();
  /** What Tab stops at. It stays the same one when others come in front of it. */
  const [active, setActive] = useState('');
  const buttons = onSelect ? ends.filter(({ isRest }) => !isRest) : [];
  const place = Math.max(
    buttons.findIndex(({ key }) => key === active),
    0,
  );

  function handleKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const last = buttons.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(place + 1, last),
      ArrowUp: Math.max(place - 1, 0),
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    list.current?.querySelectorAll('button')[next]?.focus();
  }

  return (
    <div className="relative">
      {buttons.length > 1 && (
        <p id={helpId} className="sr-only">
          The up and down arrow keys move between these. Enter opens one.
        </p>
      )}
      <ul
        ref={list}
        aria-label={heading}
        aria-describedby={buttons.length > 1 ? helpId : undefined}
        onKeyDown={handleKeyDown}
      >
        {ends.map((end, index) => {
          const { top, room } = places[index] as PlacedEnd;
          const text = (
            <>
              <span title={end.label} className="block truncate font-medium">
                {end.label}
              </span>{' '}
              <span className="block text-xs whitespace-nowrap">
                {formatValue(end.value)}
                {note?.(end) && <span className="text-muted-foreground"> {note(end)}</span>}
              </span>
            </>
          );
          const look = cn(
            'block w-full rounded-sm px-1',
            side === 'from' ? 'text-right' : 'text-left',
          );
          return (
            <li
              key={end.key}
              className="absolute inset-x-0 flex items-center"
              style={{ top, height: room }}
            >
              {onSelect && !end.isRest ? (
                <button
                  type="button"
                  tabIndex={end === buttons[place] ? 0 : -1}
                  className={cn(
                    look,
                    'outline-none hover:ring-1 hover:ring-input focus-visible:ring-2 focus-visible:ring-ring',
                  )}
                  onFocus={() => setActive(end.key)}
                  onClick={() => onSelect(end, side)}
                >
                  {text}
                </button>
              ) : (
                <span className={look}>{text}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
