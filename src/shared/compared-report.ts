import { type AlignedGroup, alignGroups, emptyFigure } from './aligned-groups.ts';
import { type Currency, currencies, defaultCurrency } from './money.ts';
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
 * the dates compared with. Groups and currencies that only `before` has are there too.
 */
export function compareReports(
  now: Report,
  before: Report,
  comparison: ReportComparison,
): ComparedReport {
  const sectionOf = (report: Report, currency: Currency) =>
    report.currencies.find((section) => section.currency === currency);
  return {
    ...now,
    comparison,
    currencies: currencies
      .toSorted((a, b) => Number(b === defaultCurrency) - Number(a === defaultCurrency))
      .flatMap((currency): ComparedReport['currencies'] => {
        const [section, other] = [sectionOf(now, currency), sectionOf(before, currency)];
        const like = section?.total ?? other?.total;
        if (!like) return [];
        const empty = emptyFigure(like);
        const aligned = alignGroups(
          section?.groups ?? [],
          [other?.groups ?? []],
          now.periods.length,
        );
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
