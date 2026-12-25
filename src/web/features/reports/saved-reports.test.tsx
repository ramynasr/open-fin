import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CurrencyReport, Report } from '@/shared/reports';
import type { SavedReport, SavedReportConfig } from '@/shared/saved-reports';
import { testId } from '@/web/lib/testing';
import { act, openPage, press, refusal } from '../records/testing';
import { periodChunks } from './print-page';
import { isSameReport, readSearch, reportSearch, searchFor } from './report-search';
import { copyName } from './saved-actions';
import { trendBars } from './trend-bars';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const config: SavedReportConfig = {
  ...{ type: 'spending', by: 'category', level: 1, bucket: 'month', refunds: 'net' },
  view: 'matrix',
  filter: { dates: { kind: 'recent', count: 12, unit: 'month' }, categoryIds: [testId(10)] },
};
const saved = (id: number, name: string, rest: Partial<SavedReport> = {}): SavedReport => ({
  ...{ id: testId(id), name, pinned: false, updatedAt: '2026-01-01', config, ...rest },
});
const empty = {
  ...{ type: 'spending', by: 'category', level: 1, bucket: 'month', refunds: 'net' },
  ...{ range: { from: '2026-01-01', to: '2026-01-31' }, periods: ['2026-01'], currencies: [] },
  leads: { income: null, spending: null, amount: null },
} satisfies Report;

/** The app on a list of saved reports that changes as the server's would. */
function openOn(
  path: string,
  list: SavedReport[],
  summary: () => unknown = () => empty,
  /** What a change waits for. */
  held?: Promise<void>,
) {
  return openPage(path, async ({ method, path, body }) => {
    if (method !== 'GET') await held;
    if (path === '/api/reports') return summary();
    const sent = body as { name: string; config: SavedReportConfig; pinned: boolean };
    const index = list.findIndex(({ id }) => path.endsWith(id));
    const found = list[index];
    if (method === 'POST') {
      if (list.some(({ name }) => name === sent.name)) {
        return refusal(409, 'name_taken', 'Another report has this name.');
      }
      list.push({ ...sent, id: testId(99), updatedAt: '2026-01-02' });
      return Response.json({ id: testId(99) }, { status: 201 });
    }
    if (method === 'PATCH' && found) list[index] = { ...found, ...sent };
    if (method === 'DELETE') list.splice(index, 1);
    return method === 'GET' ? list : null;
  });
}
const heading = (name: string) =>
  screen.findByRole('heading', { level: 1, name }, { timeout: 15_000 });

it('lists what is saved, and opens one with its settings', async () => {
  openOn('/reports/saved', [saved(1, 'Year of food', { pinned: true }), saved(2, 'Other')]);
  const link = await screen.findByRole('link', { name: 'Year of food' }, { timeout: 15_000 });
  const row = link.closest('tr') as HTMLElement;
  expect(row.textContent).toContain('Spending by category, per monthRecent 12 months');
  expect(screen.getByText('Pinned')).toBeTruthy();
  fireEvent.click(link);
  await heading('Year of food');
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'By period' }).checked).toBe(true);
  const pinned = screen.getByRole('navigation', { name: 'Pinned reports' });
  expect(within(pinned).getAllByRole('link')).toHaveLength(1);
  // Nothing is changed yet, so there is nothing to save.
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
}, 20_000);

it('saves a report under a name of its own, then its changes', async () => {
  const changes = openOn('/reports?view=matrix', [saved(1, 'Taken')]);
  await heading('Reports');
  press('Save…');
  const dialog = await screen.findByRole('dialog', { name: 'Save this report' });
  const name = within(dialog).getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Taken' } });
  fireEvent.click(within(dialog).getByText(/^Pin it/));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await within(dialog).findByText('Another report has this name.');
  fireEvent.change(name, { target: { value: 'Mine' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await heading('Mine');
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^This report/));
  expect(changes.at(-1)?.body).toMatchObject({
    name: 'Mine',
    pinned: true,
    // The rule, not the dates of today.
    config: { view: 'matrix', filter: { dates: { kind: 'recent', count: 12, unit: 'month' } } },
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Payee' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  expect(changes.at(-1)).toMatchObject({ method: 'PATCH', body: { config: { by: 'payee' } } });
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^This report/));
}, 20_000);

it('deletes the open report without waiting for its figures, and keeps the page', async () => {
  // Only the first time are there figures: a change to the list must not ask for them again.
  const answers: unknown[] = [empty];
  const url = `/reports?saved=${testId(1)}`;
  openOn(url, [saved(1, 'Tea')], () => answers.shift() ?? new Promise(() => {}));
  await heading('Tea');
  await screen.findByRole('heading', { name: 'Nothing to report' });
  const seen: string[] = [];
  const watcher = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
  watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
  fireEvent.click(screen.getByRole('button', { name: 'This report' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete report' }));
  await heading('Reports');
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Save…'));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  watcher.disconnect();
  expect(seen.filter((text) => text.includes('of this link was deleted'))).toEqual([]);
}, 20_000);

it.each([
  ['deleted', 'Delete…', 'Delete report', 'DELETE', []],
  ['saved', 'Save as new…', 'Save', 'POST', ['Tea', 'Tea copy']],
])(
  'leaves the owner where they went while a report is being %s',
  async (...wanted) => {
    const [, item, button, method, left] = wanted;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const changes = openOn(`/reports?saved=${testId(1)}`, [saved(1, 'Tea')], undefined, held);
    await heading('Tea');
    fireEvent.click(screen.getByRole('button', { name: 'This report' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await waitFor(() => expect(changes.at(-1)?.method).toBe(method));
    fireEvent.click(screen.getByRole('link', { name: 'Saved reports', hidden: true }));
    const list = await screen.findByRole('heading', { name: 'Your reports' });
    await screen.findByRole('link', { name: 'Tea' });
    release();
    // The list is up to date there, and the page stays.
    await waitFor(() =>
      expect(screen.queryAllByRole('link', { name: /^Tea/ }).map((a) => a.textContent)).toEqual(
        left,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(list.isConnected).toBe(true);
  },
  20_000,
);

it('renames, pins, duplicates and deletes from the list', async () => {
  const changes = openOn('/reports/saved', [saved(1, 'Tea')]);
  await act('Tea', 'Pin');
  await waitFor(() => expect(changes.at(-1)?.body).toEqual({ pinned: true }));
  await act('Tea', 'Duplicate');
  await screen.findByRole('link', { name: 'Tea copy' });
  expect(changes.at(-1)?.body).toEqual({ name: 'Tea copy', pinned: false, config });
  await act('Tea', 'Rename…');
  const dialog = await screen.findByRole('dialog', { name: 'Rename the report' });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Coffee' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await screen.findByRole('link', { name: 'Coffee' });
  await act('Coffee', 'Delete…');
  fireEvent.click(await screen.findByRole('button', { name: 'Delete report' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Coffee' })).toBeNull());
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Your reports'));
  expect(changes.at(-1)).toMatchObject({ method: 'DELETE' });
}, 20_000);

it('says so when a saved report is gone, or can no longer be read', async () => {
  openOn('/reports/saved', [saved(1, 'Broken', { config: null })]);
  const [cell] = await screen.findAllByText(/can no longer be read/, {}, { timeout: 15_000 });
  expect(cell).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Broken' })).toBeNull();
  cleanup();
  openOn(`/reports?saved=${testId(1)}`, [saved(1, 'Broken', { config: null })]);
  await heading('Broken');
  expect(screen.getByRole('alert').textContent).toContain('can no longer be read');
  cleanup();
  openOn(`/reports?saved=${testId(5)}`, []);
  expect(await screen.findByText(/^The saved report of this link was deleted/)).toBeTruthy();
}, 20_000);

it('gives the same report back from its search params', () => {
  const full = { ...config, excluded: 'show', chart: 'donut', level: 2 } as const;
  expect(readSearch(reportSearch(searchFor(full, testId(1))), '2026-05-17').saved).toEqual(full);
  expect(isSameReport(full, { ...full })).toBe(true);
  expect(isSameReport(full, { ...full, excluded: undefined })).toBe(false);
});

it('finds a free name for a copy', () => {
  expect(copyName('Tea', ['Tea'])).toBe('Tea copy');
  expect(copyName('Tea', ['tea COPY', 'Tea copy 2'])).toBe('Tea copy 3');
  expect(copyName('x'.repeat(80), [])).toHaveLength(80);
});

it('draws bars above and below the zero line', () => {
  const [up, down] = trendBars([300, null, -100]);
  expect(up).toMatchObject({ x: 0, y: 0, height: 18 });
  expect(down).toMatchObject({ y: 18, height: 6 });
  expect(trendBars([0, null])).toEqual([]);
});

it('splits the periods over tables that fit on paper', () => {
  const periods = Array.from({ length: 14 }, (_, index) => `P${index}`);
  const section = (amount: number) =>
    ({ currency: 'CAD', groups: [], periods: [{ amount }] }) as unknown as CurrencyReport;
  const sizes = (amount: number) =>
    periodChunks(section(amount), periods).map(({ periods }) => periods.length);
  expect(sizes(999_999)).toEqual([12, 2]);
  expect(sizes(123_456_789)).toEqual([6, 6, 2]);
});
