import { z } from 'zod';
import { type DateRangeSpec, dateRangeSpec, resolveRange } from './dates.ts';
import { idSchema } from './ids.ts';
import type { LedgerFilter } from './ledger.ts';
import { categoryKinds, countedSides, directions, transactionStatuses } from './lists.ts';

const ids = z.array(idSchema).optional();
const size = z.int().min(0).optional();
const excludable = ['accounts', 'categories', 'tags', 'payees'] as const;

/**
 * What the owner chose to look at, for the register, reports and trackers. The names and meanings
 * are those of `LedgerFilter`: AND between the parts, OR inside one. The dates are a rule, so a
 * stored filter or a link moves with today's date. This is also how to store a filter.
 */
export const filterSchema = z
  .strictObject({
    /** Only spaces is no text, which would otherwise find nothing. */
    text: z
      .string()
      .trim()
      .transform((text) => text || undefined)
      .optional(),
    accountIds: ids,
    categoryIds: ids,
    ownCategoryIds: ids,
    uncategorised: z.boolean().optional(),
    tagIds: ids,
    untagged: z.boolean().optional(),
    payeeIds: ids,
    noPayee: z.boolean().optional(),
    exclude: z.array(z.enum(excludable)).optional(),
    dates: dateRangeSpec.optional(),
    minAmount: size,
    maxAmount: size,
    direction: z.enum(directions).optional(),
    status: z.enum(transactionStatuses).optional(),
    reviewed: z.boolean().optional(),
    flagged: z.boolean().optional(),
    kinds: z.array(z.enum(categoryKinds)).optional(),
    countsAs: z.enum(countedSides).optional(),
    inReports: z.boolean().optional(),
  })
  .refine(({ minAmount = 0, maxAmount = Number.MAX_SAFE_INTEGER }) => minAmount <= maxAmount, {
    message: 'The largest amount is below the smallest',
    path: ['maxAmount'],
  });
export type Filter = z.infer<typeof filterSchema>;

/** Stands for "without a category", tag or payee among ids, in URLs and in pickers. */
export const none = 'none';

/** Goes before the id of a category to mean only what is directly in it, in URLs and in reports. */
export const ownPrefix = 'own_';

/**
 * How one part is written in the URL. Values are joined with dots, because commas and most other
 * signs would be escaped. `fields` are the parts of the filter in it. `read` gives null for text it
 * cannot read.
 */
interface Param<Field extends keyof Filter = keyof Filter> {
  fields: Field[];
  write: (filter: Filter) => string | undefined;
  read: (text: string) => Filter | null;
}

function picked<
  Key extends 'accountIds' | 'categoryIds' | 'tagIds' | 'payeeIds',
  NoneKey extends 'uncategorised' | 'untagged' | 'noPayee' = never,
  OwnKey extends 'ownCategoryIds' = never,
>(
  name: (typeof excludable)[number],
  key: Key,
  noneKey?: NoneKey,
  ownKey?: OwnKey,
): Param<Key | NoneKey | OwnKey | 'exclude'> {
  return {
    fields: [key, ...(noneKey ? [noneKey] : []), ...(ownKey ? [ownKey] : []), 'exclude'],
    write(filter) {
      const values = [...new Set(filter[key])].sort();
      if (ownKey) values.push(...[...new Set(filter[ownKey])].sort().map((id) => ownPrefix + id));
      if (noneKey && filter[noneKey]) values.push(none);
      if (values.length === 0) return undefined;
      return [...(filter.exclude?.includes(name) ? ['not'] : []), ...values].join('.');
    },
    read(text) {
      const values = text.split('.');
      const isExcluded = values[0] === 'not';
      if (isExcluded) values.shift();
      const hasNone = noneKey !== undefined && values.at(-1) === none;
      if (hasNone) values.pop();
      if (values.length === 0 && !hasNone) return null;
      const isOwn = (value: string) => ownKey !== undefined && value.startsWith(ownPrefix);
      const [own, whole] = [values.filter(isOwn), values.filter((value) => !isOwn(value))];
      return {
        ...(whole.length > 0 && { [key]: whole }),
        ...(own.length > 0 && { [ownKey as OwnKey]: own.map((id) => id.slice(ownPrefix.length)) }),
        ...(hasNone && { [noneKey]: true }),
        ...(isExcluded && { exclude: [name] }),
      };
    },
  };
}

const yesOrNo = <Key extends 'reviewed' | 'flagged' | 'inReports'>(key: Key): Param<Key> => ({
  fields: [key],
  write: ({ [key]: value }) => (value === undefined ? undefined : value ? 'yes' : 'no'),
  read: (text) => (text === 'yes' || text === 'no' ? { [key]: text === 'yes' } : null),
});

function writeDates(spec: DateRangeSpec): string {
  switch (spec.kind) {
    case 'all':
      return 'all';
    case 'fixed':
      return `${spec.from}..${spec.to}`;
    case 'since':
      return `${spec.from}..`;
    case 'last-full':
      return `last-${spec.count}-${spec.unit}`;
    case 'recent':
      return `recent-${spec.count}-${spec.unit}`;
  }
}

function readDates(text: string): Filter | null {
  const [, name, count, unit] = /^(last|recent)-(\d+)-(\w+)$/.exec(text) ?? [];
  const [from, to, ...rest] = text.split('..');
  const spec = name
    ? { kind: name === 'last' ? 'last-full' : name, count: Number(count), unit }
    : text === 'all'
      ? { kind: 'all' }
      : rest.length === 0 &&
        (to ? { kind: 'fixed', from, to } : to === '' && { kind: 'since', from });
  const { data } = dateRangeSpec.safeParse(spec);
  return data ? { dates: data } : null;
}

const params = {
  q: {
    fields: ['text'],
    write: ({ text }) => text?.trim() || undefined,
    read: (text) => ({ text }),
  },
  account: picked('accounts', 'accountIds'),
  category: picked('categories', 'categoryIds', 'uncategorised', 'ownCategoryIds'),
  tag: picked('tags', 'tagIds', 'untagged'),
  payee: picked('payees', 'payeeIds', 'noPayee'),
  date: {
    fields: ['dates'],
    write: ({ dates }) => dates && writeDates(dates),
    read: readDates,
  },
  amount: {
    fields: ['minAmount', 'maxAmount'],
    write: ({ minAmount, maxAmount }) =>
      minAmount === undefined && maxAmount === undefined
        ? undefined
        : `${minAmount ?? ''}..${maxAmount ?? ''}`,
    read(text) {
      const [, min, max] = /^(\d*)\.\.(\d*)$/.exec(text) ?? [];
      if (!min && !max) return null;
      return { ...(min && { minAmount: Number(min) }), ...(max && { maxAmount: Number(max) }) };
    },
  },
  direction: {
    fields: ['direction'],
    write: ({ direction }) => direction,
    read: (text) => ({ direction: text as Filter['direction'] }),
  },
  status: {
    fields: ['status'],
    write: ({ status }) => status,
    read: (text) => ({ status: text as Filter['status'] }),
  },
  reviewed: yesOrNo('reviewed'),
  flagged: yesOrNo('flagged'),
  kind: {
    fields: ['kinds'],
    write: ({ kinds }) =>
      categoryKinds.filter((kind) => kinds?.includes(kind)).join('.') || undefined,
    read: (text) => ({ kinds: text.split('.') as Filter['kinds'] }),
  },
  counts: {
    fields: ['countsAs'],
    write: ({ countsAs }) => countsAs,
    read: (text) => ({ countsAs: text as Filter['countsAs'] }),
  },
  reports: yesOrNo('inReports'),
} satisfies Record<string, Param>;

/** `never`, so a type error below, while a field of `Filter` is in no param and would be lost. */
type ParamNames = [
  Exclude<keyof Filter, (typeof params)[keyof typeof params]['fields'][number]>,
] extends [never]
  ? readonly string[]
  : never;

/** The search params a filter uses. A page must not use these names for anything else. */
export const filterParamNames: ParamNames = Object.keys(params);

type FilterParams = { [Name in keyof typeof params]?: string };

/** The filter as search params, without the empty parts. The same filter gives the same text. */
export function filterToParams(filter: Filter): FilterParams {
  const entries = Object.entries(params).map(([name, { write }]) => [name, write(filter)]);
  return Object.fromEntries(entries.filter(([, text]) => text !== undefined));
}

function readParams(values: Record<string, unknown>): { filter: Filter; unreadable: string[] } {
  const filter: Filter = {};
  const unreadable: string[] = [];
  for (const [name, { read }] of Object.entries(params)) {
    const value = values[name];
    if (value === undefined) continue;
    const part = typeof value === 'string' ? read(value) : null;
    const { data } = filterSchema.safeParse(part);
    if (!data) unreadable.push(name);
    else {
      const exclude = [...(filter.exclude ?? []), ...(data.exclude ?? [])];
      Object.assign(filter, data, exclude.length > 0 && { exclude });
    }
  }
  return { filter, unreadable };
}

/** The filter in a page's search params. Parts that cannot be read are left out. */
export const filterFromParams = (values: Record<string, unknown>): Filter =>
  readParams(values).filter;

/** The same filter without empty parts, for example a list of accounts with nothing in it. */
export const tidyFilter = (filter: Filter): Filter => filterFromParams(filterToParams(filter));

/** The filter with those parts changed that differ between two others, such as before and after. */
export function changeFilter(filter: Filter, before: Filter, after: Filter): Filter {
  const [old, changed] = [filterToParams(before), filterToParams(after)];
  const result = filterToParams(filter);
  for (const name of Object.keys(params) as (keyof typeof params)[]) {
    if (old[name] !== changed[name]) result[name] = changed[name];
  }
  return filterFromParams(result);
}

/**
 * For a route's `validateSearch`: the filter's own search params. Unreadable ones are `undefined`,
 * because the router would keep the text of one that is missing here.
 */
export const filterSearch = (values: Record<string, unknown>): FilterParams => ({
  ...Object.fromEntries(filterParamNames.map((name) => [name, undefined])),
  ...filterToParams(filterFromParams(values)),
});

/**
 * The same search params as the query of an API request, for `validate('query', …)`. Here a part
 * that cannot be read is an error, because leaving it out would find more records than were asked
 * for. Other names in the query are ignored, so it can be combined: `ownQuery.and(filterQuery)`.
 */
export const filterQuery = z
  .object(
    // Named one by one, so that the typed client may send a list in another param beside them.
    Object.fromEntries(filterParamNames.map((name) => [name, z.string().optional()])) as Record<
      keyof typeof params,
      z.ZodOptional<z.ZodString>
    >,
  )
  .transform((values, context) => {
    const { filter, unreadable } = readParams(values);
    for (const name of unreadable) {
      context.addIssue({
        code: 'custom',
        path: [name],
        message: 'Not a filter this can be read as',
      });
    }
    return filter;
  });

/** The filter for `ledgerLines`, with the date rule worked out for the day `on`. */
export function toLedgerFilter(
  { dates, ...rest }: Filter,
  scope: LedgerFilter['scope'],
  on: string,
): LedgerFilter {
  return { ...rest, scope, ...(dates && resolveRange(dates, on)) };
}
