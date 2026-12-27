import { beforeAll, expect, it } from 'vitest';
import { randomFor } from '../../../db/seed/index.ts';
import { resolveRange, today } from '../../../shared/dates.ts';
import { type Filter, none, ownPrefix, toLedgerFilter } from '../../../shared/filters.ts';
import { categoryKinds } from '../../../shared/lists.ts';
import {
  type Drill,
  type ReportConfig,
  refundPolicies,
  reportBuckets,
  reportGroupings,
  reportLines,
  reportParts,
  reportTypes,
  sumLines,
} from '../../../shared/reports.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { createTestDb } from '../../lib/testing.ts';
import { fillLedger } from '../../lib/testing-ledger.ts';
import { readCategories } from '../reference/service.ts';
import { readReportLines } from './service.ts';

/**
 * The ledger picks the lines behind a figure (`figureFilter`), and the browser and the other reports pick
 * them out of all lines (`reportLines`). Both have to find the very same, on many made-up records.
 */
const db = createTestDb();
beforeAll(() => fillLedger(db, 1500));

const random = randomFor('line-pages');
const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
const some = <T>(values: readonly T[], most: number) => [
  ...new Set(Array.from({ length: 1 + Math.floor(random() * most) }, () => pick(values))),
];
const maybe = <T>(value: T) => (random() < 0.5 ? value : undefined);

const categoryIds = ['food', 'home', 'pay', 'moves', 'groceries', 'eating-out', 'coffee', 'bonus'];
const keysOf = {
  account: ['everyday', 'savings', 'card', 'dollars', 'shared', 'side'],
  category: [...categoryIds, ...categoryIds.map((id) => ownPrefix + id)],
  payee: Array.from({ length: 40 }, (_, nth) => `payee-${nth}`),
  tag: ['trip', 'work', 'gift'],
};
/** Of every kind of bucket, whatever the report is by, as a link can be from before it was changed. */
const periods = [
  ...[
    '2025-03',
    '2024-Q2',
    '2025',
    '2023-01',
    '2019',
    '0000',
    '9999',
    '9999-Q4',
    '2025-12..2026-02',
  ],
  ...['2024-Q4..2025-Q1', '2023..2024', '2024-11..2025-Q2', '2025-Q3..2026-02', '2030-01..2031-12'],
];
const fixed = (from: string, to: string) => ({ kind: 'fixed', from, to }) as const;
const filters: Filter[] = [
  ...[{}, {}, { dates: { kind: 'all' } as const }, { dates: fixed('2025-02-10', '2025-08-20') }],
  ...[{ dates: fixed('2023-01-01', '2026-06-30') }, { text: 'epicerie' }, { flagged: true }],
  ...[{ categoryIds: ['food'] }, { categoryIds: ['coffee'], exclude: ['categories' as const] }],
  ...[{ tagIds: ['trip'], untagged: true }, { except: { tagIds: ['work'] } }, { noPayee: true }],
  ...[{ accountIds: ['dollars', 'card'] }, { direction: 'in' as const }, { inReports: false }],
  ...[
    { countsAs: 'income' as const },
    { kinds: ['transfer' as const] },
    { status: 'pending' as const },
  ],
];

function aReport(): { config: ReportConfig; filter: Filter; drill: Drill } {
  const by = pick(reportGroupings);
  const config = {
    ...{ type: pick(reportTypes), by, level: 1 + Math.floor(random() * 3) },
    ...{ bucket: pick(reportBuckets), refunds: pick(refundPolicies) },
    excluded: maybe('show' as const),
  };
  const keys = some([...keysOf[by], ...keysOf[by], none, 'gone', `${ownPrefix}gone`], 3);
  const drill: Drill = {
    currency: random() < 0.7 ? 'CAD' : 'USD',
    period: maybe(pick(periods)),
    part: maybe(pick(reportParts)),
    group: maybe({ keys, except: maybe(true) }),
  };
  return { config, filter: pick(filters), drill };
}

/** The answer from every line of the report, as it was once worked out for each page. */
function fromAllLines({ config, filter, drill }: ReturnType<typeof aReport>) {
  const scope = config.excluded === 'show' ? 'all' : 'reports';
  const lines = ledgerLines(db, toLedgerFilter(filter, scope, today()));
  const found = reportLines(lines, config, { categories: readCategories(db) }, drill).reverse();
  return {
    found,
    total: { amount: sumLines(found, config, drill.part), count: found.length },
    kinds: categoryKinds.filter((kind) => found.some((line) => line.kind === kind)),
    range: { from: null, to: null, ...(filter.dates && resolveRange(filter.dates, today())) },
  };
}

it('has the same lines on its pages as all lines of the report give', () => {
  const seen = { empty: 0, pages: 0, groups: 0, periods: 0, kinds: new Set<string>() };
  for (let nth = 0; nth < 1500; nth += 1) {
    const report = aReport();
    const { config, filter, drill } = report;
    const what = JSON.stringify(report);
    const { found, total, kinds, range } = fromAllLines(report);
    const limit = pick([1, 7, 50, 200]);
    const pages = Math.min(Math.ceil(found.length / limit), 4) || 1;
    let cursor: string | undefined;
    for (let page = 0; page < pages; page += 1) {
      const answer = readReportLines(db, config, filter, drill, { cursor, limit });
      const items = found.slice(page * limit, (page + 1) * limit);
      const last = items.at(-1);
      const isMore = found.length > (page + 1) * limit;
      const nextCursor = last && isMore ? `${last.date}_${last.id}` : null;
      expect(answer, what).toEqual({ items, nextCursor, total, kinds, range });
      cursor = answer.nextCursor ?? undefined;
      seen.pages += 1;
    }
    if (found.length === 0) seen.empty += 1;
    else if (drill.group) seen.groups += 1;
    else if (drill.period) seen.periods += 1;
    for (const kind of kinds) seen.kinds.add(kind);
  }
  expect(seen.kinds.size).toBe(3);
  expect(seen.empty).toBeLessThan(750);
  expect(Math.min(seen.groups, seen.periods)).toBeGreaterThan(100);
}, 120_000);

it('goes on from any place, also that of a line that is gone', () => {
  const report = { ...aReport(), filter: {}, drill: { currency: 'CAD' } as const };
  const { found } = fromAllLines(report);
  for (const cursor of ['2025-01-31_', '2025-01-31_part-5', '2025-01-31_zzz', '1999-01-01_a']) {
    const { items } = readReportLines(db, report.config, {}, report.drill, { cursor, limit: 9 });
    const rest = found.filter(({ date, id }) => `${date}_${id}` < cursor);
    expect(items).toEqual(rest.slice(0, 9));
  }
});
