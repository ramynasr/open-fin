import type { SwatchKey } from './chart-colors';

export interface ChartPeriod {
  key: string;
  label: string;
}

/** One row of figures over the chart's periods. A null is a period without data. */
export interface ChartGroup {
  key: string;
  label: string;
  /** The stored colour. Without one, the colour follows from `key`. */
  color?: SwatchKey;
  values: readonly (number | null)[];
}

export interface FoldedGroup extends ChartGroup {
  /** Keys of the groups it adds up, for opening their transactions. */
  members: readonly string[];
}

export const OTHER_KEY = 'everything-else';

const size = ({ values }: ChartGroup) =>
  Math.abs(values.reduce<number>((sum, value) => sum + (value ?? 0), 0));

/** Keeps the `topN` largest groups, largest first, and adds the rest up as "Everything else". */
export function foldGroups(
  groups: readonly ChartGroup[],
  topN: number,
): { shown: ChartGroup[]; other?: FoldedGroup } {
  const ranked = groups.toSorted((a, b) => size(b) - size(a));
  const rest = ranked.slice(topN);
  const [first] = rest;
  if (!first) return { shown: ranked };
  const values = first.values.map((_, period) =>
    rest.reduce<number | null>((sum, { values }) => {
      const value = values[period] ?? null;
      return value === null ? sum : (sum ?? 0) + value;
    }, null),
  );
  return {
    shown: ranked.slice(0, topN),
    other: {
      key: OTHER_KEY,
      label: 'Everything else',
      values,
      members: rest.map(({ key }) => key),
    },
  };
}
