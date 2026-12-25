import { type AlignedGroup, alignGroups, emptyFigure } from './aligned-groups.ts';
import { type Currency, leadingFirst } from './money.ts';
import type { ComparedGroup, ComparedReport, Report, ReportComparison } from './reports.ts';

const withOther =
  (hasShares: boolean) =>
  ({ others: [other], ...group }: AlignedGroup): ComparedGroup => ({
    ...group,
    share: hasShares ? group.share : null,
    children: group.children.map(withOther(hasShares)),
    other: other ?? emptyFigure(group),
  });

/**
 * Puts beside every figure of a report the same one of `before`, a report with the same settings about
 * the dates compared with. Groups and currencies that only `before` has are there too. A currency with
 * something to show in either comes first, and among equals `first`, the owner's default.
 */
export function compareReports(
  now: Report,
  before: Report,
  comparison: ReportComparison,
  first?: Currency,
): ComparedReport {
  const sectionOf = (report: Report, currency: Currency) =>
    report.currencies.find((section) => section.currency === currency);
  // Whichever leads the two together leads one of them.
  const leadOf = (side: keyof Report['leads']) => {
    const has = (currency: Currency) =>
      now.leads[side] === currency || before.leads[side] === currency;
    const order = leadingFirst(has, first);
    return { order, lead: order.find(has) ?? null };
  };
  const { order, lead } = leadOf('amount');
  return {
    ...now,
    comparison,
    leads: { income: leadOf('income').lead, spending: leadOf('spending').lead, amount: lead },
    currencies: order.flatMap((currency): ComparedReport['currencies'] => {
      const [section, other] = [sectionOf(now, currency), sectionOf(before, currency)];
      const like = section?.total ?? other?.total;
      if (!like) return [];
      const empty = emptyFigure(like);
      const aligned = alignGroups(section?.groups ?? [], [other?.groups ?? []], now.periods.length);
      return [
        {
          currency,
          total: section?.total ?? empty,
          periods: section?.periods ?? now.periods.map(() => empty),
          groups: aligned.map(withOther((section?.total.amount ?? 0) > 0)),
          other: other?.total ?? empty,
        },
      ];
    }),
  };
}
