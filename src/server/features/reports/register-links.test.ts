import { beforeAll, expect, it } from 'vitest';
import { randomFor } from '../../../db/seed/index.ts';
import { today } from '../../../shared/dates.ts';
import {
  type Filter,
  filterFromParams,
  filterToParams,
  toLedgerFilter,
} from '../../../shared/filters.ts';
import { newId } from '../../../shared/ids.ts';
import type { LedgerLine } from '../../../shared/ledger.ts';
import { categoryKinds } from '../../../shared/lists.ts';
import {
  buildReport,
  type Drill,
  type ReportConfig,
  refundPolicies,
  registerFilter,
  reportBuckets,
  reportGroupings,
  reportLines,
  reportParts,
  reportTypes,
} from '../../../shared/reports.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
} from '../../lib/testing.ts';
import { readReference } from '../reference/service.ts';

/** Made-up lines of every kind in 2026, a third of them of zero, some of them left out of reports. */
const db = createTestDb();
const random = randomFor('register-links');
const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
const accounts = [
  addAccount(db, { name: 'Chequing' }),
  addAccount(db, { name: 'Shared', excludeFromReports: true }),
  addAccount(db, { name: 'Dollars', currency: 'USD' }),
].map(({ id }) => id);
const [tops, subs] = [new Map<string, string>(), new Map<string, string>()];
for (const kind of categoryKinds) {
  const { id } = addCategory(db, `Top ${kind}`, { kind });
  tops.set(kind, id);
  subs.set(kind, addCategory(db, `Sub ${kind}`, { parentId: id }).id);
}
const categories = [...tops.values(), ...subs.values(), null];
const tags = ['Trip', 'Work', 'Gift'].map((name) => addTag(db, name).id);
const payees = ['Shop', 'Cafe'].map((name) => addPayee(db, name).id);

const anAmount = () => pick([0, -1, 1]) * (1 + Math.floor(random() * 9000));
const isOut = () => pick([undefined, undefined, false, true]);
const someTags = () => tags.filter(() => random() < 0.3);
const aPart = () => ({
  amount: anAmount(),
  categoryId: pick(categories),
  excludeFromReports: isOut(),
  tagIds: someTags(),
});
beforeAll(() => {
  for (let made = 0; made < 260; made += 1) {
    const parts = made % 6 === 0 ? [aPart(), aPart()] : undefined;
    addTransaction(db, {
      ...aPart(),
      ...(parts && { parts, amount: parts.reduce((sum, { amount }) => sum + amount, 0) }),
      accountId: pick(accounts),
      payeeId: pick([...payees, null]),
      date: `2026-0${pick([1, 2, 3, 4, 5, 6])}-15`,
    });
  }
});

const found = new Map<string, Set<string>>();
/** The lines the register shows for a link, which gets there as text in a URL. */
function idsBehind(filter: Filter): Set<string> {
  const params = filterToParams(filter);
  const key = JSON.stringify(params);
  const ids =
    found.get(key) ??
    new Set(
      ledgerLines(db, toLedgerFilter(filterFromParams(params), 'all', today())).map(({ id }) => id),
    );
  found.set(key, ids);
  return ids;
}

const dates = { kind: 'fixed', from: '2026-01-01', to: '2026-06-30' } as const;
const filters = (): Filter[] => [
  {},
  { direction: 'in' },
  { direction: 'out' },
  { countsAs: 'expense' },
  { countsAs: 'income', direction: 'out' },
  { inReports: false },
  { kinds: ['transfer'] },
  { kinds: ['expense', 'transfer'], direction: 'out' },
  { categoryIds: [tops.get('expense') as string] },
  { tagIds: [tags[0] as string] },
  { payeeIds: [payees[0] as string], exclude: ['payees'] },
];
const kindsIn = (lines: LedgerLine[]) =>
  categoryKinds.filter((kind) => lines.some((line) => line.kind === kind));

/** Checks the link of every drill-down there is for each report, and counts them. */
function sweep(
  drillsFor: (config: ReportConfig, groups: string[]) => Drill[],
  bucket: ReportConfig['bucket'] = 'month',
) {
  const reference = readReference(db, true);
  const counts = { links: 0, exact: 0, none: 0, zeros: 0 };
  for (const type of reportTypes)
    for (const by of reportGroupings)
      for (const refunds of refundPolicies)
        for (const excluded of [undefined, 'show'] as const)
          for (const part of filters()) {
            const config: ReportConfig = { type, by, refunds, excluded, level: 1, bucket };
            const filter: Filter = { ...part, dates };
            const scope = excluded ? 'all' : 'reports';
            const lines = ledgerLines(db, toLedgerFilter(filter, scope, today()));
            const { currencies } = buildReport(lines, config, reference, dates);
            const groups = [...new Set(currencies.flatMap((c) => c.groups.map(({ key }) => key)))];
            for (const drill of drillsFor(config, groups)) {
              const behind = reportLines(lines, config, reference, drill);
              const kinds = kindsIn(behind);
              const link = registerFilter({
                ...{ filter, config, drill, kinds, range: dates },
                ...reference,
              });
              if (!link) {
                counts.none += 1;
                continue;
              }
              counts.links += 1;
              const ids = idsBehind(link.filter);
              const about = JSON.stringify([config, filter, drill, link]);
              const missing = behind.filter(({ id }) => !ids.has(id));
              if (missing.length > 0) expect.fail(`Lines are missing: ${about}`);
              if (!link.isExact) continue;
              counts.exact += 1;
              if (ids.size !== behind.length) expect.fail(`It is not exact: ${about}`);
              if (behind.some(({ amount }) => amount === 0)) counts.zeros += 1;
            }
          }
  return counts;
}

it('links to the lines behind every figure, and says when there are others', () => {
  const counts = sweep(({ type }, groups) =>
    (['CAD', 'USD'] as const).flatMap((currency): Drill[] => [
      { currency },
      { currency, period: '2026-02' },
      { currency, period: '2026-02..2026-04' },
      ...(type === 'income' ? [] : [{ currency, part: 'refunds' as const }]),
      ...(type === 'net'
        ? (['income', 'spending'] as const).map((part) => ({ currency, part, period: '2026-03' }))
        : groups.slice(0, 3).flatMap((key) => [
            { currency, group: { keys: [key] } },
            { currency, group: { keys: [key], except: true } },
          ])),
    ]),
  );
  // Most are exact, and many of those have a line of zero.
  expect(counts.none).toBe(0);
  expect(counts.exact).toBeGreaterThan(counts.links / 2);
  expect(counts.zeros).toBeGreaterThan(1000);
}, 60_000);

it.each(reportBuckets)(
  'claims nothing for a figure the report by %s does not have',
  (bucket) => {
    const [currency, unknown] = ['CAD', newId()] as const;
    const [top, sub] = [tops.get('expense'), subs.get('expense')];
    const groups = [
      'none',
      unknown,
      `own_${top}`,
      `own_${sub}`,
      `own_${unknown}`,
      `${top}`,
      `${sub}`,
    ];
    const counts = sweep(
      () => [
        ...['2026-02', '2026-Q1', '2026', '2026-01..2026-02', '2025', '2025-Q4..2026-Q1'].map(
          (period): Drill => ({ currency, period }),
        ),
        ...reportParts.map((part): Drill => ({ currency, part })),
        ...groups.flatMap((key): Drill[] => [
          { currency, group: { keys: [key] } },
          { currency, group: { keys: [key], except: true } },
        ]),
      ],
      bucket,
    );
    expect(counts.none).toBeGreaterThan(1000);
    expect(counts.exact).toBeGreaterThan(1000);
  },
  60_000,
);
