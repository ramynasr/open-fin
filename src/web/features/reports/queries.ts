import { infiniteQueryOptions, keepPreviousData, useQuery } from '@tanstack/react-query';
import type { RangeComparison } from '@/shared/comparison';
import type { DetailQuery } from '@/shared/detail';
import { type Filter, filterToParams } from '@/shared/filters';
import type { ExportLayout } from '@/shared/report-table';
import { type Drill, drillToParams, type ReportConfig } from '@/shared/reports';
import type { SummaryQuery } from '@/shared/summary';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { useToday } from '@/web/lib/today';

const dependsOn = [
  'transactions',
  'accounts',
  'categories',
  'tags',
  'payees',
  'attachments',
] as const;

const toParams = ({ level, ...config }: Partial<ReportConfig>, filter: Filter) => ({
  ...filterToParams(filter),
  ...config,
  level: level?.toString(),
});

/**
 * One report. What `config` leaves out has the default of `reportQuery`. `on` is the day from `useToday`.
 */
export const reportQueryOptions = (
  on: string,
  config: Partial<ReportConfig>,
  filter: Filter,
  compare?: RangeComparison,
) => {
  const query = { ...toParams(config, filter), compare };
  return featureQuery({
    // The date rule moves with the day, so a page left open overnight asks again.
    queryKey: ['reports', 'summary', query, on],
    dependsOn,
    queryFn: () => send(api.reports.$get({ query })),
  });
};

/** A report for a page or card. The last one stays while the next is loading. */
export const useReport = (
  config: Partial<ReportConfig>,
  filter: Filter,
  compare?: RangeComparison,
) =>
  useQuery({
    ...reportQueryOptions(useToday(), config, filter, compare),
    placeholderData: keepPreviousData,
  });

/** All about one category, payee or tag. The last answer stays while other dates are loading. */
export function useDetail(own: DetailQuery, filter: Filter) {
  const on = useToday();
  const query = { ...own, ...filterToParams(filter) };
  return useQuery({
    ...featureQuery({
      queryKey: ['reports', 'detail', query, on],
      dependsOn,
      queryFn: () => send(api.reports.detail.$get({ query })),
    }),
    placeholderData: keepPreviousData,
  });
}

/** How a month or a year went. The last answer stays while another period is loading. */
export function useSummary(query: SummaryQuery) {
  const on = useToday();
  return useQuery({
    ...featureQuery({
      // Not under 'summary', which is the name of a report's totals here.
      queryKey: ['reports', 'review', query, on],
      dependsOn,
      queryFn: () => send(api.reports.summary.$get({ query })),
    }),
    placeholderData: keepPreviousData,
  });
}

/** The lines behind one figure of a report on the day `on`, page by page. */
export const reportLinesOptions = (
  on: string,
  config: Partial<ReportConfig>,
  filter: Filter,
  drill: Drill,
) => {
  const query = { ...toParams(config, filter), ...drillToParams(drill) };
  return infiniteQueryOptions({
    queryKey: ['reports', 'lines', query, on],
    meta: { dependsOn },
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      send(api.reports.lines.$get({ query: { ...query, cursor: pageParam } })),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
};

interface ExportedReport {
  config: ReportConfig;
  filter: Filter;
  compare?: RangeComparison;
}

/** Where the file of a report is, for a plain link that downloads it. */
export function exportUrl(
  { config, filter, compare }: ExportedReport,
  layout: ExportLayout,
): string {
  const params = Object.entries({ ...toParams(config, filter), compare, layout });
  const given = params.filter((param): param is [string, string] => param[1] !== undefined);
  return `/api/reports/export?${new URLSearchParams(given)}`;
}

export const savedReportsQuery = featureQuery({
  queryKey: ['reports', 'saved'],
  // Their filters hold the ids of these, which a merge replaces.
  dependsOn: ['categories', 'tags', 'payees'],
  queryFn: () => send(api.reports.saved.$get()),
});
