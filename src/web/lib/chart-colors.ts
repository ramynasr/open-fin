/** The colours a category or tag can be given. The key is what gets stored; themes set the value. */
export const chartSwatches = [
  { key: 'blue', label: 'Blue', color: 'var(--chart-1)' },
  { key: 'green', label: 'Green', color: 'var(--chart-2)' },
  { key: 'amber', label: 'Amber', color: 'var(--chart-3)' },
  { key: 'rose', label: 'Rose', color: 'var(--chart-4)' },
  { key: 'violet', label: 'Violet', color: 'var(--chart-5)' },
  { key: 'copper', label: 'Copper', color: 'var(--chart-6)' },
  { key: 'teal', label: 'Teal', color: 'var(--chart-7)' },
  { key: 'olive', label: 'Olive', color: 'var(--chart-8)' },
] as const;

export type SwatchKey = (typeof chartSwatches)[number]['key'];

/** For "Everything else" and comparison lines, which stand for no single series. */
export const neutralColor = 'var(--input)';

function slotOf(key: string): number {
  const swatch = chartSwatches.findIndex((candidate) => candidate.key === key);
  if (swatch !== -1) return swatch;
  let hash = 0;
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % chartSwatches.length;
}

const colorAt = (slot: number) =>
  (chartSwatches[slot % chartSwatches.length] ?? chartSwatches[0]).color;

/** The colour for a position, a stored swatch key, or any other key such as an id. */
export function seriesColor(series: string | number): string {
  return colorAt(typeof series === 'number' ? series : slotOf(series));
}

/**
 * Colours for the series of one chart. A stored colour is always kept. Other series start from
 * `seriesColor(key)` and step to a free colour when it is taken, in key order so that a new ranking
 * repaints nothing. Past eight series colours repeat, so charts fold the smallest ones together.
 */
export function seriesColors(
  series: readonly { key: string; color?: SwatchKey }[],
): Map<string, string> {
  const colors = new Map<string, string>();
  for (const { key, color } of series) if (color) colors.set(key, seriesColor(color));
  const taken = new Set(colors.values());
  const others = series.filter(({ color }) => !color).map(({ key }) => key);
  for (const key of others.sort()) {
    const preferred = slotOf(key);
    const free = chartSwatches.findIndex((_, step) => !taken.has(colorAt(preferred + step)));
    const color = colorAt(preferred + Math.max(free, 0));
    colors.set(key, color);
    taken.add(color);
  }
  return colors;
}
