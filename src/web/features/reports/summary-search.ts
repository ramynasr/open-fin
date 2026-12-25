import { addPeriods, periodOf, periodUnit } from '@/shared/dates';
import { currencies } from '@/shared/money';
import { type Drill, drillQuery, drillToParams } from '@/shared/reports';
import { summaryQuery } from '@/shared/summary';
import { ownSearch } from '@/web/lib/search-params';
import type { OwnParams } from '@/web/lib/url-filter';

export const summaryUnits = ['month', 'year'] as const;
export type SummaryUnit = (typeof summaryUnits)[number];

const { period } = summaryQuery.shape;
const { group } = drillQuery.shape;

export const summarySearch = ownSearch({
  /** For the last full month or this year, which a link without `period` keeps moving with today. */
  per: summaryUnits,
  /** Any other month or year. Its key says which it is. */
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

/** What to show first: the last month that is over, or the year so far. */
export const usualPeriod = (unit: SummaryUnit, on: string): string =>
  unit === 'month' ? addPeriods(periodOf(on, 'month'), -1) : periodOf(on, 'year');

const unitOf = (key: string): SummaryUnit => (periodUnit(key) === 'year' ? 'year' : 'month');

/** The search params for a period. The usual one is not named, so that a link to it moves on. */
export function periodParams(key: string, on: string): OwnParams {
  const unit = unitOf(key);
  const isUsual = key === usualPeriod(unit, on);
  return {
    per: isUsual && unit === 'year' ? unit : undefined,
    period: isUsual ? undefined : key,
  };
}

/** What the search params ask for on the day `on`, with the defaults filled in. */
export function readSearch(search: SummarySearch, on: string) {
  const unit = search.period ? unitOf(search.period) : (search.per ?? 'month');
  const current = periodOf(on, unit);
  const { currency, part, month, group } = search;
  return {
    unit,
    // One that has not begun has nothing to show.
    period:
      search.period && search.period > current ? current : (search.period ?? usualPeriod(unit, on)),
    open: currency && {
      drill: drillQuery.parse({ currency, part, period: month, group }) as Drill,
      isOther: search.of === 'other',
    },
  };
}
export type SummaryState = ReturnType<typeof readSearch>;
