import { z } from 'zod';
import { rangeComparison } from './comparison.ts';
import { dateRangeSpec } from './dates.ts';
import { filterSchema, refuseTooMuch } from './filters.ts';
import { recordName } from './records.ts';
import { refundPolicies, reportBuckets, reportGroupings, reportTypes } from './reports.ts';

export const chartKinds = ['bars', 'donut', 'time'] as const;
export type ChartKind = (typeof chartKinds)[number];
/** The table of a report: one total per group, or every group against every period. */
export const reportViews = ['totals', 'matrix'] as const;
export type ReportView = (typeof reportViews)[number];

/**
 * Everything about a report, as it is stored. The filter is kept as `filterSchema` has it, dates as a
 * rule, so that a report about "the recent 12 months" moves along, and so that `storedIds` in
 * `src/server/lib/reassign.ts` finds the ids of categories, payees and tags in it. It is strict: a
 * report that says something this version does not know is refused rather than shown wrong.
 */
export const savedReportConfig = z.strictObject({
  type: z.enum(reportTypes),
  by: z.enum(reportGroupings),
  level: z.int().min(1).max(9),
  bucket: z.enum(reportBuckets),
  refunds: z.enum(refundPolicies),
  excluded: z.literal('show').optional(),
  view: z.enum(reportViews),
  /** Left out, the page picks the one that suits the dates. */
  chart: z.enum(chartKinds).optional(),
  /** "The period before" moves along with the dates. Two dates of choice stay. */
  compare: rangeComparison.optional(),
  /** Its dates have to be said, `{ kind: 'all' }` for all time: without them the page picks some. */
  filter: filterSchema.safeExtend({ dates: dateRangeSpec }),
});
export type SavedReportConfig = z.infer<typeof savedReportConfig>;

export const savedReportCreate = z.strictObject({
  name: recordName,
  pinned: z.boolean().optional(),
  // With more in its filter it could be saved, but its figures never asked for.
  config: savedReportConfig.superRefine(({ filter }, context) => refuseTooMuch(filter, context)),
});
export type SavedReportCreate = z.infer<typeof savedReportCreate>;

/** Send only what changes. */
export const savedReportUpdate = savedReportCreate.partial();
export type SavedReportUpdate = z.infer<typeof savedReportUpdate>;

export interface SavedReport {
  id: string;
  name: string;
  pinned: boolean;
  updatedAt: string;
  /** Null when what is stored can no longer be read. */
  config: SavedReportConfig | null;
}
