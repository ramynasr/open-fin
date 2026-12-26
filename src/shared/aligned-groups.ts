import { type Figure, ownPart, type ReportGroup } from './reports.ts';

/** A group of one report beside the same group in others. */
export interface AlignedGroup extends ReportGroup {
  /** One for each of the other reports, in their order. Null where it has no such group. */
  others: (Figure | null)[];
  children: AlignedGroup[];
}

const { compare } = new Intl.Collator('en-CA', { numeric: true });

const nothing: Figure = { amount: 0, income: 0, spending: 0, refunds: 0, count: 0 };

/** A figure without lines. It says that none are left out where `like` says how many are. */
export const emptyFigure = (like?: Figure): Figure => ({
  ...nothing,
  ...(like?.leftOut !== undefined && { leftOut: 0 }),
});

const figureOf = ({
  amount,
  income,
  spending,
  refunds,
  count,
  leftOut,
  leftOutRefunds,
}: Figure): Figure => ({
  ...{ amount, income, spending, refunds, count },
  ...(leftOut !== undefined && { leftOut }),
  ...(leftOutRefunds !== undefined && { leftOutRefunds }),
});

/**
 * Puts the groups of other reports, made with the same settings, beside those of one report. Groups that
 * only the others have come last, with nothing in them now: by their exact amount in all the others
 * together, largest first, and equal ones by name. When a category has sub-categories on any side, the
 * lines directly in it are a part of it on every side, so that the parts add up. `periods` is how many
 * the report has. Where the groups of the report have no shares, those with nothing have none either.
 */
export function alignGroups(
  now: readonly ReportGroup[],
  others: readonly (readonly ReportGroup[])[],
  periods: number,
  isShared = true,
): AlignedGroup[] {
  const hasShares = isShared && now.every(({ share }) => share !== null);
  const maps = others.map((groups) => new Map(groups.map((group) => [group.key, group])));
  const known = new Set(now.map(({ key }) => key));
  const gone = new Map(
    others.flat().flatMap((group) => (known.has(group.key) ? [] : [[group.key, group]])),
  );
  const align = (group: ReportGroup, isGone: boolean): AlignedGroup => {
    const counterparts = maps.map((map) => map.get(group.key));
    const sides = [isGone ? undefined : group, ...counterparts];
    const hasParts = sides.some((side) => side && side.children.length > 0);
    const [parts = [], ...otherParts] = sides.map((side) =>
      hasParts && side?.children.length === 0 ? [ownPart(side)] : (side?.children ?? []),
    );
    return {
      ...group,
      others: counterparts.map((side) => (side ? figureOf(side) : null)),
      children: alignGroups(parts, otherParts, periods, hasShares),
    };
  };
  const sizeOf = ({ others }: AlignedGroup) =>
    others.reduce((sum, figure) => sum + (figure?.amount ?? 0), 0);
  return [
    ...now.map((group) => align(group, false)),
    ...[...gone.values()]
      .map((group) => {
        const { key, name, colour, children } = group;
        const share = hasShares ? 0 : null;
        const empty = { ...emptyFigure(group), share, periods: Array(periods).fill(null) };
        return align({ key, name, colour, ...empty, children }, true);
      })
      .sort((a, b) => sizeOf(b) - sizeOf(a) || compare(a.name, b.name)),
  ];
}
