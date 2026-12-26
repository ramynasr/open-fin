import { z } from 'zod';
import { type DateRangeSpec, dateRangeSpec, resolveRange } from './dates.ts';
import { idSchema } from './ids.ts';
import type { LedgerFilter } from './ledger.ts';
import { categoryKinds, countedSides, directions, transactionStatuses } from './lists.ts';

const ids = z.array(idSchema).optional();
const recordParts = {
  accountIds: ids,
  categoryIds: ids,
  ownCategoryIds: ids,
  uncategorised: z.boolean().optional(),
  tagIds: ids,
  untagged: z.boolean().optional(),
  payeeIds: ids,
  noPayee: z.boolean().optional(),
};
type RecordParts = z.infer<z.ZodObject<typeof recordParts>>;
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
    ...recordParts,
    /** Turns these lists around: everything but what is in them. */
    exclude: z.array(z.enum(excludable)).optional(),
    /** Leaves these out of what the other parts find. */
    except: z.strictObject(recordParts).optional(),
    dates: dateRangeSpec.optional(),
    minAmount: size,
    maxAmount: size,
    direction: z.enum(directions).optional(),
    status: z.enum(transactionStatuses).optional(),
    reviewed: z.boolean().optional(),
    flagged: z.boolean().optional(),
    hasFiles: z.boolean().optional(),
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

/** Which records a filter names for one of its lists: some, only directly in some, or none at all. */
export interface Picked {
  ids: string[];
  /** Categories without what is under them. Always empty for other records. */
  own: string[];
  none: boolean;
}
export type RecordList = (typeof excludable)[number];

/** The word for one record of each list, as in a search, a chip or the grouping of a report. */
export const recordLists = {
  account: 'accounts',
  category: 'categories',
  tag: 'tags',
  payee: 'payees',
} as const satisfies Record<string, RecordList>;

/** Where a filter keeps the records of each list. */
export const recordFields = {
  accounts: { ids: 'accountIds' },
  categories: { ids: 'categoryIds', own: 'ownCategoryIds', none: 'uncategorised' },
  tags: { ids: 'tagIds', none: 'untagged' },
  payees: { ids: 'payeeIds', none: 'noPayee' },
} as const satisfies Record<RecordList, RecordFields>;
interface RecordFields {
  ids: 'accountIds' | 'categoryIds' | 'tagIds' | 'payeeIds';
  own?: 'ownCategoryIds';
  none?: 'uncategorised' | 'untagged' | 'noPayee';
}

function readPicked(parts: RecordParts, list: RecordList): Picked {
  const { ids, own, none }: RecordFields = recordFields[list];
  return {
    ids: [...new Set(parts[ids])],
    own: [...new Set(own && parts[own])],
    none: Boolean(none && parts[none]),
  };
}

function writePicked(list: RecordList, picked: Picked): RecordParts {
  const { ids, own, none }: RecordFields = recordFields[list];
  return {
    ...(picked.ids.length > 0 && { [ids]: picked.ids }),
    ...(own && picked.own.length > 0 && { [own]: picked.own }),
    ...(none && picked.none && { [none]: true }),
  };
}

export const noRecords: Picked = { ids: [], own: [], none: false };
export const hasRecords = ({ ids, own, none }: Picked) => none || ids.length + own.length > 0;
export const joinPicked = (a: Picked, b: Picked): Picked => ({
  ids: [...new Set([...a.ids, ...b.ids])],
  own: [...new Set([...a.own, ...b.own])],
  none: a.none || b.none,
});

/** The records a filter wants and those it leaves out, whichever way it says so. */
export function pickedIn(filter: Filter, list: RecordList): { wanted: Picked; left: Picked } {
  const [main, left] = [readPicked(filter, list), readPicked(filter.except ?? {}, list)];
  return filter.exclude?.includes(list)
    ? { wanted: noRecords, left: joinPicked(main, left) }
    : { wanted: main, left };
}

/** The filter with other records in one list, in the shortest way to say it. */
export function withPicked(
  filter: Filter,
  list: RecordList,
  { wanted, left }: { wanted: Picked; left: Picked },
): Filter {
  const isTurned = !hasRecords(wanted) && hasRecords(left);
  const fields: string[] = Object.values(recordFields[list]);
  const others = <Parts extends object>(parts: Parts) =>
    Object.fromEntries(Object.entries(parts).filter(([key]) => !fields.includes(key))) as Parts;
  const { exclude = [], except = {}, ...rest } = filter;
  const turned = [...exclude.filter((other) => other !== list), ...(isTurned ? [list] : [])];
  const apart = { ...others(except), ...(!isTurned && writePicked(list, left)) };
  return {
    ...others(rest),
    ...writePicked(list, isTurned ? left : wanted),
    ...(turned.length > 0 && { exclude: turned }),
    ...(Object.keys(apart).length > 0 && { except: apart }),
  };
}

/** What a filter in a URL can hold: a longer one would not fit beside the rest of the request. */
export const mostRecords = 300;
export const longestText = 300;

/** Why a filter is too much for a URL, or null when it is not. */
export function tooMuchFor(filter: Filter): string | null {
  if ((filter.text?.length ?? 0) > longestText) {
    return `This text is too long. ${longestText} characters is the most`;
  }
  const count = excludable
    .flatMap((list) => Object.values(pickedIn(filter, list)))
    .reduce((sum, { ids, own }) => sum + ids.length + own.length, 0);
  return count > mostRecords ? `This names too many records. ${mostRecords} is the most` : null;
}

/** For a schema of what is sent: `.superRefine(refuseTooMuch)`. What is stored is still read. */
export function refuseTooMuch(filter: Filter, context: z.core.$RefinementCtx) {
  const message = tooMuchFor(filter);
  if (message) context.addIssue({ code: 'custom', message });
}

type FieldsOf<List extends RecordList> =
  (typeof recordFields)[List][keyof (typeof recordFields)[List]] & keyof Filter;

const picked = <List extends RecordList>(
  list: List,
): Param<FieldsOf<List> | 'exclude' | 'except'> => {
  const { own, none: noneKey }: RecordFields = recordFields[list];
  const write = ({ ids, own, none: hasNone }: Picked) => [
    ...ids.toSorted(),
    ...own.toSorted().map((id) => ownPrefix + id),
    ...(hasNone ? [none] : []),
  ];
  const isOwn = (value: string) => own !== undefined && value.startsWith(ownPrefix);
  const read = (values: string[]): Picked => {
    const hasNone = noneKey !== undefined && values.at(-1) === none;
    const ids = hasNone ? values.slice(0, -1) : values;
    return {
      ids: ids.filter((value) => !isOwn(value)),
      own: ids.filter(isOwn).map((id) => id.slice(ownPrefix.length)),
      none: hasNone,
    };
  };
  return {
    fields: [...(Object.values(recordFields[list]) as FieldsOf<List>[]), 'exclude', 'except'],
    write(filter) {
      const { wanted, left } = pickedIn(filter, list);
      const apart = hasRecords(left) ? ['not', ...write(left)] : [];
      return [...write(wanted), ...apart].join('.') || undefined;
    },
    read(text) {
      const values = text.split('.');
      const at = values.indexOf('not');
      const [wanted, left] = at < 0 ? [values, null] : [values.slice(0, at), values.slice(at + 1)];
      // A list that ends in "not", or is empty, says nothing.
      if (left?.length === 0) return null;
      return withPicked({}, list, {
        wanted: read(wanted),
        left: left ? read(left) : noRecords,
      });
    },
  };
};

const yesOrNo = <Key extends 'reviewed' | 'flagged' | 'hasFiles' | 'inReports'>(
  key: Key,
): Param<Key> => ({
  fields: [key],
  write: ({ [key]: value }) => (value === undefined ? undefined : value ? 'yes' : 'no'),
  read: (text) => (text === 'yes' || text === 'no' ? { [key]: text === 'yes' } : null),
});

/** A range of dates as text for a URL. */
export function writeDates(spec: DateRangeSpec): string {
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

/** Null for text that is not a range. */
export function readDates(text: string): DateRangeSpec | null {
  const [, name, count, unit] = /^(last|recent)-(\d+)-(\w+)$/.exec(text) ?? [];
  const [from, to, ...rest] = text.split('..');
  const spec = name
    ? { kind: name === 'last' ? 'last-full' : name, count: Number(count), unit }
    : text === 'all'
      ? { kind: 'all' }
      : rest.length === 0 &&
        (to ? { kind: 'fixed', from, to } : to === '' && { kind: 'since', from });
  return dateRangeSpec.safeParse(spec).data ?? null;
}

const params = {
  q: {
    fields: ['text'],
    write: ({ text }) => text?.trim() || undefined,
    read: (text) => ({ text }),
  },
  account: picked('accounts'),
  category: picked('categories'),
  tag: picked('tags'),
  payee: picked('payees'),
  date: {
    fields: ['dates'],
    write: ({ dates }) => dates && writeDates(dates),
    read(text) {
      const dates = readDates(text);
      return dates && { dates };
    },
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
  files: yesOrNo('hasFiles'),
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
      const except = { ...filter.except, ...data.except };
      Object.assign(
        filter,
        data,
        exclude.length > 0 && { exclude },
        Object.keys(except).length > 0 && { except },
      );
    }
  }
  return { filter, unreadable };
}

/** The filter in a page's search params. Parts that cannot be read are left out. */
export const filterFromParams = (values: Record<string, unknown>): Filter =>
  readParams(values).filter;

/** The names of the parts that `filterFromParams` leaves out, for a page to say so. */
export const unreadableParams = (values: Record<string, unknown>): string[] =>
  readParams(values).unreadable;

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
    refuseTooMuch(filter, context);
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
