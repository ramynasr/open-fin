import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type TrackerSettings, trackerFigures, trackerLines } from '@/shared/trackers';
import { stubServer } from '@/web/features/accounts/testing';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId, testLine } from '@/web/lib/testing';

const [on, since] = ['2026-05-17', '2025-01-01'];
const food = testId(10);
const settings: TrackerSettings = {
  ...{ name: 'Food at home', kind: 'category', itemIds: [food], accountIds: null },
  ...{ currency: 'CAD', monthlyTarget: 20_000, averageMonths: 3 },
};
function serve(count: number) {
  const lines = trackerLines([testLine('2026-05-02', -8000, [food])], settings);
  const { figures } = trackerFigures(lines, settings, 80, { on, since });
  const about = { name: settings.name, settings, figures, problem: null };
  const trackers = Array.from({ length: count }, (_, index) => {
    return { ...about, id: testId(50 + index), gone: { items: 0, accounts: 0 } };
  });
  const range = { from: '2026-05-01', to: on };
  return stubServer(() => ({ month: '2026-05', range, since, trackers }));
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has the first four trackers with the month so far', async () => {
  serve(6);
  const card = await loadCard('trackers');
  const rows = within(card).getAllByRole('listitem');
  expect(rows).toHaveLength(4);
  expect(card.textContent).toMatch(/May 2026.*Food at home.*\$80\.00 of \$200\.00/);
  expect(within(card).getByRole('link', { name: 'All 6 trackers' })).toBeTruthy();
});

it('offers to add one when there are none', async () => {
  serve(0);
  const card = await loadCard('trackers');
  expect(card.textContent).toMatch(/Follow what you spend on a few things/);
  expect(within(card).getByRole('link', { name: 'Add a tracker' })).toBeTruthy();
});

it('hides every amount', async () => {
  serve(1);
  expect((await loadCard('trackers', { isHidden: true })).textContent).not.toMatch(anyAmount);
});
