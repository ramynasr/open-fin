import { defaultNetWorthRange, type NetWorthRange, netWorthRanges } from '@/shared/net-worth';
import { ownSearch } from '@/web/lib/search-params';

/** One line for the net, or one for what is held and one for what is owed. */
export const chartModes = ['net', 'sides'] as const;
export type ChartMode = (typeof chartModes)[number];
export const modeLabels: Record<ChartMode, string> = { net: 'Net', sides: 'Assets and debts' };

/** What the button shows, and what it stands for. */
export const rangeLabels: Record<NetWorthRange, { short: string; label: string }> = {
  '1m': { short: '1M', label: 'Past month' },
  '3m': { short: '3M', label: 'Past 3 months' },
  '6m': { short: '6M', label: 'Past 6 months' },
  '1y': { short: '1Y', label: 'Past year' },
  '5y': { short: '5Y', label: 'Past 5 years' },
  ytd: { short: 'YTD', label: 'Year to date' },
  all: { short: 'All', label: 'All records' },
};

export const netWorthSearch = ownSearch({ range: netWorthRanges, chart: chartModes });

/** What the search params ask for, with the defaults filled in. */
export const readSearch = ({ range, chart }: ReturnType<typeof netWorthSearch>) => ({
  range: range ?? defaultNetWorthRange,
  chart: chart ?? 'net',
});

/** The search params for a choice. A default does not name itself. */
export const toSearch = ({ range, chart }: ReturnType<typeof readSearch>) => ({
  range: range === defaultNetWorthRange ? undefined : range,
  chart: chart === 'net' ? undefined : chart,
});
