import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { NetWorthSection } from '@/shared/net-worth';
import type { LineSeries } from '@/web/components/charts/charts';
import { PrivacyProvider } from '@/web/components/money';
import { NetWorthChart } from './net-worth-chart';

type Props = Parameters<typeof LineSeries>[0];
const drawn = vi.hoisted(() => vi.fn());
// The axis is only drawn in a box with a size, which there is none of here.
vi.mock('@/web/components/charts/charts', () => ({
  LineSeries: (props: Props) => {
    drawn(props);
    return null;
  },
}));
afterEach(cleanup);

const section: NetWorthSection = {
  currency: 'CAD',
  range: { from: '2026-05-16', to: '2026-05-17' },
  partlySince: null,
  points: [{ date: '2026-05-17', assets: 1234_56, debts: 200_00 }],
  accounts: [],
};

it.each([
  [false, '$1,234.56', '$1,235'],
  [true, '••••', '••••'],
])('writes the amounts and those on the axis, hidden: %s', (hidden, value, tick) => {
  render(
    <PrivacyProvider hidden={hidden}>
      <NetWorthChart section={section} mode="sides" />
    </PrivacyProvider>,
  );
  const [{ formatValue, formatTick, lines }] = drawn.mock.lastCall as [Props];
  expect(formatValue(1234_56)).toBe(value);
  expect(formatTick?.(1234_56)).toBe(tick);
  expect(lines.map(({ label, values }) => [label, values])).toEqual([
    ['Assets', [1234_56]],
    ['Debts', [200_00]],
  ]);
});
