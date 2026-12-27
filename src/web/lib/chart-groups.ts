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

/** The keys of the groups that "Everything else" does not add up, also of those a chart does not show. */
export function keysOutside(
  { members }: Pick<FoldedGroup, 'members'>,
  groups: readonly Pick<ChartGroup, 'key'>[],
): string[] {
  const folded = new Set(members);
  return groups.map(({ key }) => key).filter((key) => !folded.has(key));
}

/** Keeps the `topN` largest groups, largest first, and adds the rest up as "Everything else". */
export function foldGroups(
  groups: readonly ChartGroup[],
  topN: number,
): { shown: ChartGroup[]; other?: FoldedGroup } {
  // Worked out before the sort, which compares each group many times.
  const sizes = new Map(groups.map((group) => [group, size(group)]));
  const sizeOf = (group: ChartGroup) => sizes.get(group) ?? 0;
  const ranked = groups.toSorted((a, b) => sizeOf(b) - sizeOf(a));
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
