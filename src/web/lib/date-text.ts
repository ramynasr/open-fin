import { addDays, type DateRangeSpec, dateRangePresets, isoDate } from '@/shared/dates';

const locale = 'en-CA';
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** "Mar 9, 2026" */
export const formatDate = (date: string): string => day.format(new Date(date));
/** "March 2026", for a month key */
export const formatMonth = (key: string): string => month.format(new Date(`${key}-01`));

export const monthNames = Array.from({ length: 12 }, (_, index) =>
  new Date(Date.UTC(2026, index)).toLocaleString(locale, { month: 'long', timeZone: 'UTC' }),
);

/**
 * Reads a date a person typed. Null when it is not clearly one: "03/04/2026" could be March or
 * April. A date without a year is in the same year as `on`.
 */
export function parseDate(text: string, on: string): string | null {
  const typed = text.trim().toLowerCase();
  if (typed === 'today') return on;
  if (typed === 'yesterday') return addDays(on, -1);

  const numbers =
    /^(?<y>\d{4})([-/. ]?)(?<m>\d{2})\2(?<d>\d{2})$/.exec(typed) ??
    /^(?<y>\d{4})[-/. ](?<m>\d{1,2})[-/. ](?<d>\d{1,2})$/.exec(typed);
  const words =
    /^(?<m>[a-z]{3,})\.? (?<d>\d{1,2})(?:,? (?<y>\d{4}))?$/.exec(typed) ??
    /^(?<d>\d{1,2}) (?<m>[a-z]{3,})\.?(?:,? (?<y>\d{4}))?$/.exec(typed);
  const { y = on.slice(0, 4), m = '', d = '' } = (numbers ?? words)?.groups ?? {};
  // "Sept" is short for its month like "Sep" is.
  const named = monthNames.findIndex((name) => name.toLowerCase().startsWith(m)) + 1;
  const date = [y, words ? String(named) : m, d].map((part) => part.padStart(2, '0')).join('-');
  return isoDate.safeParse(date).data ?? null;
}

const presetLabels: Record<keyof typeof dateRangePresets, string> = {
  'month-to-date': 'Month to date',
  'quarter-to-date': 'Quarter to date',
  'year-to-date': 'Year to date',
  'last-month': 'Last month',
  'last-quarter': 'Last quarter',
  'last-year': 'Last year',
  'recent-2-months': 'Recent 2 months',
  'recent-3-months': 'Recent 3 months',
  'recent-6-months': 'Recent 6 months',
  'recent-12-months': 'Recent 12 months',
  'all-time': 'All time',
};

export const rangePresets = Object.entries(presetLabels).map(([key, label]) => ({
  label,
  spec: dateRangePresets[key as keyof typeof dateRangePresets] as DateRangeSpec,
}));

const ruleOf = (spec: DateRangeSpec) =>
  'unit' in spec ? `${spec.kind} ${spec.count} ${spec.unit}` : spec.kind;

/** The preset a range is, if it is one. */
export const presetOf = (spec: DateRangeSpec) =>
  rangePresets.find((preset) => ruleOf(preset.spec) === ruleOf(spec));

/** A stored range in words: the rule, not the dates it stands for today. */
export function describeRange(spec: DateRangeSpec): string {
  const preset = presetOf(spec);
  if (preset) return preset.label;
  switch (spec.kind) {
    case 'all':
      return 'All time';
    case 'fixed':
      return spec.from === spec.to
        ? formatDate(spec.from)
        : `${formatDate(spec.from)} to ${formatDate(spec.to)}`;
    case 'since':
      return `Since ${formatDate(spec.from)}`;
    // One period is always a preset, so these are plural.
    case 'last-full':
      return `Last ${spec.count} full ${spec.unit}s`;
    case 'recent':
      return `Recent ${spec.count} ${spec.unit}s`;
  }
}
