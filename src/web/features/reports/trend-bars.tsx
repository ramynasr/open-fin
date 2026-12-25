import { type SwatchKey, seriesColor } from '@/web/lib/chart-colors';

const HEIGHT = 24;

/** Where each bar goes in a box 100 wide and 24 high. Amounts below zero hang from the zero line. */
export function trendBars(values: readonly (number | null)[]) {
  const high = Math.max(0, ...values.map((value) => value ?? 0));
  const low = Math.min(0, ...values.map((value) => value ?? 0));
  const scale = HEIGHT / (high - low || 1);
  const step = 100 / Math.max(values.length, 1);
  return values.flatMap((value, index) => {
    if (!value) return [];
    // A small amount still shows, beside a large one.
    const height = Math.max(Math.abs(value) * scale, 1);
    const y = value > 0 ? high * scale - height : Math.min(high * scale, HEIGHT - height);
    return { x: index * step, y, width: step * 0.8, height };
  });
}

/**
 * How a row went from period to period, as small bars. Plain SVG, because a table has one in each
 * row. It is for the eye only: the figures themselves are in the cells beside it.
 */
export function TrendBars({
  values,
  color = 'blue',
}: {
  values: readonly (number | null)[];
  color?: SwatchKey;
}) {
  return (
    <svg
      aria-hidden
      viewBox={`0 0 100 ${HEIGHT}`}
      preserveAspectRatio="none"
      className="block h-5 w-full"
      fill={seriesColor(color)}
    >
      {trendBars(values).map((bar) => (
        <rect key={bar.x} {...bar} />
      ))}
    </svg>
  );
}
