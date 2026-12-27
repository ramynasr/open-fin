import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addPeriods } from '@/shared/dates';
import { type Currency, formatMoney } from '@/shared/money';
import { averageOfRow, fullPeriods } from '@/shared/report-table';
import type { CurrencyReport, Figure, Report, ReportGroup } from '@/shared/reports';
import { hiddenAmount, PrivacyProvider } from '@/web/components/money';
import { ReportMatrix } from './report-matrix';

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const figure = (amount: number): Figure => ({
  amount,
  income: 0,
  spending: amount,
  refunds: 0,
  count: amount === 0 ? 0 : 1,
});
const sum = (figures: readonly (Figure | null)[]) =>
  figure(figures.reduce((total, part) => total + (part?.amount ?? 0), 0));

/** The same made-up amounts each time, some below zero, and with nothing in one period out of five. */
function madeUp() {
  let seed = 7;
  return () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % 5 === 0 ? null : figure((seed % 900_000) - 40_000);
  };
}

/** Spending by payee, or by category with two under each, for each month up to June 2026. */
function reportOf(
  count: number,
  months: number,
  { nested = false, currency = 'CAD' as Currency } = {},
) {
  const periods = Array.from({ length: months }, (_, at) => addPeriods('2026-06', at + 1 - months));
  const next = madeUp();
  const group = (key: string, children: ReportGroup[] = []): ReportGroup => {
    const own = periods.map(next);
    return {
      ...sum(own),
      key,
      name: `Group ${key}`,
      colour: null,
      share: null,
      periods: own,
      children,
    };
  };
  const groups = Array.from({ length: count }, (_, index) =>
    group(`${index}`, nested ? [group(`${index}-a`), group(`${index}-b`)] : []),
  );
  const totals = periods.map((_, at) => sum(groups.map((one) => one.periods[at] ?? null)));
  const section: CurrencyReport = { currency, total: sum(totals), periods: totals, groups };
  const report = {
    ...{ type: 'spending', by: nested ? 'category' : 'payee', bucket: 'month' },
    ...{ refunds: 'net', excluded: 'hide', comparison: null, since: '2000-01-01' },
    range: { from: `${periods[0]}-01`, to: '2026-06-30' },
    ...{ periods, currencies: [section] },
  } as unknown as Report;
  return { report, section, onDrill: vi.fn() };
}

const grid = () => screen.getByRole('grid');
const widths = () =>
  [...grid().querySelectorAll('col')].map((col) => Number.parseFloat(col.style.width));

/** How many amounts `work` formats. */
function formatted(work: () => void): number {
  const format = vi.spyOn(Intl.NumberFormat.prototype as { format: unknown }, 'format', 'get');
  work();
  const { length } = format.mock.calls;
  format.mockRestore();
  return length;
}

it('formats the amounts on screen, and not those of 2,000 payees over ten years', () => {
  const props = reportOf(2000, 120);
  const first = formatted(() => render(<ReportMatrix {...props} />));
  const drawn = grid().querySelectorAll('td').length;
  expect(drawn).toBeLessThan(60 * 123);
  expect(first).toBeLessThanOrEqual(drawn + 4);
});

it('draws only the rows that are new when a category opens', () => {
  render(<ReportMatrix {...reportOf(500, 24, { nested: true })} />);
  const opened = formatted(() => fireEvent.click(screen.getByRole('button', { name: 'Group 0' })));
  expect(screen.getByRole('rowheader', { name: 'Group 0-a' })).toBeTruthy();
  // Every row on screen has another number by then, but none of those below has to be made anew.
  expect(opened).toBeLessThanOrEqual(grid().querySelectorAll('td').length + 4);
});

it.each<Currency>(['CAD', 'USD'])(
  'is as wide as the longest of all its amounts in %s',
  (currency) => {
    const props = reportOf(300, 12, { nested: true, currency });
    render(<ReportMatrix {...props} />);
    const { report, section } = props;
    const span = fullPeriods(report, '2026-07-01', '2000-01-01');
    if (!span) throw new Error('No full periods');
    const widthOf = (amounts: number[]) =>
      Math.max(84, ...amounts.map((amount) => formatMoney(amount, currency).length * 7.5 + 22));
    const expected = (rows: Pick<ReportGroup, 'amount' | 'periods'>[]) => [
      widthOf(
        rows.flatMap(({ amount, periods }) => [
          amount,
          averageOfRow(periods, report.periods, span).amount,
        ]),
      ),
      widthOf(rows.flatMap(({ periods }) => periods.flatMap((one) => one?.amount ?? []))),
    ];
    const total = { ...section.total, periods: section.periods };
    const shown = () => [widths()[1], widths()[3]];
    expect(shown()).toEqual(expected([...section.groups, total]));
    const [first] = section.groups;
    fireEvent.click(screen.getByRole('button', { name: 'Group 0' }));
    expect(shown()).toEqual(expected([...section.groups, ...(first?.children ?? []), total]));
  },
);

it('hides every amount, and is as wide whatever they are', () => {
  render(
    <PrivacyProvider hidden>
      <ReportMatrix {...reportOf(3, 2)} />
    </PrivacyProvider>,
  );
  expect(grid().textContent).not.toContain('$');
  expect(within(grid()).getAllByText(hiddenAmount).length).toBeGreaterThan(0);
  expect([widths()[1], widths()[3]]).toEqual([84, 84]);
});
