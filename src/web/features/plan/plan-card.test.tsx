import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MonthPlan } from '@/shared/plan-api';
import { stubServer } from '../accounts/testing';
import { anyAmount, loadCard, openCard } from '../overview/testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const none = { count: 0, amount: 0 };
const plan = (changes: object = {}) =>
  ({
    ...{ currency: 'CAD', available: 254_750, days: 15, perDay: 16_983 },
    income: { total: 300_000, custom: null, rows: [{ key: 'pay' }] },
    ...{ bills: { rows: [] }, goals: { rows: [] }, planned: { rows: [], skipped: [] } },
    earlier: { income: none, bills: none },
    ...changes,
  }) as unknown as MonthPlan;
const nothing = { income: { total: 0, custom: null, rows: [] } };
const serve = (currencies: MonthPlan[], missingAfter: string | null = null) =>
  stubServer(() => ({ month: '2026-05', state: 'current', missingAfter, currencies }));

it('shows what is left this month and a day, with one request for the plan of the page', async () => {
  const sent = serve([plan()]);
  const card = await loadCard('plan');
  expect(card.textContent).toBe(
    'Plan this monthMay 2026, CADLeft to spend$2,547.50$169.83 a day for the 15 days left, with today. Your income is $3,000.00.',
  );
  expect(within(card).getByRole('link').getAttribute('href')).toBe('/plan');
  // Without a month, so that the server says which one it is.
  expect(sent.map(({ path }) => path)).toEqual(['/api/plan']);
});

it('says so when more goes out than comes in, and on the last day', async () => {
  serve([plan({ available: -1_050, days: 1, perDay: -1_050 })]);
  const { textContent } = await loadCard('plan');
  expect(textContent).toMatch(/Planned beyond your income-\$10\.50-\$10\.50 a day for today, the/);
});

it('keeps the currency that the server puts first, and names the others', async () => {
  serve([plan({ currency: 'USD' }), plan({ available: -7_700 })]);
  const { textContent } = await loadCard('plan');
  expect(textContent).toMatch(/May 2026, USD.*US\$2,547\.50.*Also -\$77\.00 in CAD$/);
});

it('says what the figures leave out', async () => {
  const earlier = { bills: { count: 2, amount: 9_000 }, income: { count: 1, amount: 100 } };
  serve([plan({ earlier })], '2026-05-20');
  const { textContent } = await loadCard('plan');
  expect(textContent).toContain('Not in this: 2 bills from earlier months, still open.');
  expect(textContent).toContain('Not in this: 1 payment to you from earlier months, still open.');
  expect(textContent).toContain('What repeats is not in this after May 20, 2026.');
});

it('says that there is no plan yet, also when something was spent', async () => {
  serve([plan({ ...nothing, available: -5_000, perDay: -333 })]);
  const card = await loadCard('plan');
  expect(card.textContent).toContain('There is no plan yet.');
  expect(card.textContent).not.toMatch(anyAmount);
  const link = within(card).getByRole('link', { name: 'add your income and bills' });
  expect(link.getAttribute('href')).toBe('/recurring');
});

it.each([
  ['an income of the owner', { income: { total: 0, custom: 0, rows: [] } }],
  ['a planned item', { ...nothing, planned: { rows: [{ id: 'a' }], skipped: [] } }],
  ['an item that is left out this month', { ...nothing, planned: { rows: [], skipped: [{}] } }],
])('has a plan with only %s', async (_, only) => {
  serve([plan(only)]);
  expect((await loadCard('plan')).textContent).toContain('Left to spend');
});

it('hides every amount when amounts are hidden', async () => {
  serve([plan(), plan({ currency: 'USD' })]);
  const card = await loadCard('plan', { isHidden: true });
  expect(card.textContent).toContain('Left to spend');
  expect(card.textContent).not.toMatch(anyAmount);
});

it('keeps about its height while it loads', async () => {
  stubServer(() => new Promise(() => {}));
  expect((await openCard('plan')).className).toMatch(/min-h-/);
});
