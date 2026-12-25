import { periodUnit } from '@/shared/dates';
import { currencies } from '@/shared/money';
import { type Drill, drillQuery, drillToParams } from '@/shared/reports';
import { type SummaryQuery, type SummaryUnit, summaryQuery, summaryUnits } from '@/shared/summary';
import { ownSearch } from '@/web/lib/search-params';
import type { OwnParams } from '@/web/lib/url-filter';

const { period } = summaryQuery.shape;
const { group } = drillQuery.shape;

export const summarySearch = ownSearch({
  /** For the last full month or this year, which a link without `period` keeps moving on with. */
  per: summaryUnits,
  /** A month or a year that was chosen. It stays, also when it is the usual one. */
  period: (text) => period.safeParse(text).success,
  // The figure whose lines are open beside the page.
  currency: currencies,
  part: ['income', 'spending'],
  month: (text) => period.safeParse(text).success && text.length === 7,
  group: (text) => group.safeParse(text).success,
  /** The figure is that of the period before. */
  of: ['other'],
});
export type SummarySearch = ReturnType<typeof summarySearch>;

/** Takes the open figure out of the URL. */
export const nothingOpen: OwnParams = {
  currency: undefined,
  part: undefined,
  month: undefined,
  group: undefined,
  of: undefined,
};

/** Search params that open the lines behind a figure. */
export const openFigure = ({ period, ...drill }: Drill, isOther = false): OwnParams => ({
  ...nothingOpen,
  ...drillToParams(drill),
  month: period,
  of: isOther ? 'other' : undefined,
});

/** Search params that follow the usual month or year, for which the server decides what that is. */
export const usual = (unit: SummaryUnit): OwnParams => ({
  period: undefined,
  per: unit === 'year' ? unit : undefined,
});

/** What the search params ask for, with the defaults filled in. */
export function readSearch({ per, period, currency, part, month, group, of }: SummarySearch) {
  const query: SummaryQuery = period ? { period } : per === 'year' ? { per } : {};
  const isYear = period ? periodUnit(period) === 'year' : per === 'year';
  return {
    query,
    unit: (isYear ? 'year' : 'month') satisfies SummaryUnit as SummaryUnit,
    open: currency && {
      drill: drillQuery.parse({ currency, part, period: month, group }) as Drill,
      isOther: of === 'other',
    },
  };
}
export type SummaryState = ReturnType<typeof readSearch>;
