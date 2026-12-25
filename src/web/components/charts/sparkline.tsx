import { seriesColor } from '@/web/lib/chart-colors';

interface SparklineProps {
  /** Says what the line shows, for example "Rising since January". */
  label: string;
  values: readonly (number | null)[];
  /** A stored swatch key. */
  color?: string;
}

const HEIGHT = 32;
const INSET = 2;

/** A path across a box 100 wide and 32 high, with a gap wherever a value is missing. */
export function sparklinePath(values: readonly (number | null)[]): string {
  const known = values.filter((value) => value !== null);
  const low = Math.min(...known);
  const range = Math.max(...known) - low;
  let path = '';
  values.forEach((value, index) => {
    if (value === null) return;
    const x = (index / Math.max(values.length - 1, 1)) * 100;
    const level = range === 0 ? 0.5 : (value - low) / range;
    const y = HEIGHT - INSET - level * (HEIGHT - 2 * INSET);
    path += `${(values[index - 1] ?? null) === null ? 'M' : 'L'}${+x.toFixed(2)},${+y.toFixed(2)}`;
  });
  return path;
}

/**
 * A small trend line without axes, for cards and table rows. It is plain SVG and not Recharts,
 * because a table may hold dozens of them.
 */
export function Sparkline({ label, values, color = 'blue' }: SparklineProps) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 100 ${HEIGHT}`}
      preserveAspectRatio="none"
      className="block size-full"
    >
      <path
        d={sparklinePath(values)}
        fill="none"
        stroke={seriesColor(color)}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
