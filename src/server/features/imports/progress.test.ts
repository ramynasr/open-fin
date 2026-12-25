import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountDetail, AccountKind } from '../../../shared/accounts.ts';
import { addDays } from '../../../shared/dates.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { readProgress } from './progress.ts';
import { importCalls, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 3, 2, 12), toFake: ['Date'] });
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday', institution: 'RBC' }).id;
});
afterEach(() => {
  vi.useRealTimers();
});
const { upload, confirm, commit, undo } = importCalls(() => ({ app, accountId }));

const known = (
  institution: string | null,
  kind: AccountKind = 'cash',
  closedAt: string | null = null,
) => ({ importedThrough: '2026-03-31', institution, kind, closedAt });

it('is none for an account that nothing was imported into', () => {
  expect(readProgress({ ...known('RBC'), importedThrough: null }, '2026-04-02')).toBeNull();
});

it.each([
  ['RBC', 'cash', 90],
  // A card's download only goes to its last statement.
  ['RBC Royal Bank', 'credit', 30],
  ['TD Canada Trust', 'cash', 120],
  ['Puffin Savings', 'cash', 90],
  [null, 'credit', 90],
] as const)('goes by how far back a download from %s goes, on a %s account', (bank, kind, days) => {
  const until = addDays('2026-03-31', days);
  const stateOn = (day: string) => readProgress(known(bank, kind), day)?.state;
  expect(readProgress(known(bank, kind), '2026-04-01')).toEqual({
    ...{ through: '2026-03-31', until, daysBack: days, state: 'fine' },
  });
  const days14 = addDays(until, -14);
  expect([days14, addDays(days14, 1), until, addDays(until, 1)].map(stateOn)).toEqual([
    ...['fine', 'soon', 'soon', 'late'],
  ]);
});

it('does not ask for a file for a closed account', () => {
  const closed = known('RBC', 'cash', '2026-04-01T00:00:00.000Z');
  expect(readProgress(closed, '2027-01-01')).toMatchObject({ state: 'fine' });
});

it('follows what is imported and undone, also by a file without new rows', async () => {
  const read = async () => {
    const response = await app.request(`/api/accounts/${accountId}`);
    return ((await response.json()) as AccountDetail).account.imported;
  };
  const save = async (through: string) => {
    const file = statement([['T1', '2026-03-02', '-4.75', 'CAFE']]);
    const { id } = await upload(file.replace('<DTEND>20260331', `<DTEND>${through}`));
    await confirm(id);
    return (await commit(id)).id;
  };
  expect(await read()).toBeNull();
  await save('20260310');
  expect(await read()).toMatchObject({ through: '2026-03-10', state: 'fine' });
  const second = await save('20260331');
  expect(await read()).toMatchObject({ through: '2026-03-31', until: '2026-06-29' });
  await undo(second);
  expect(await read()).toMatchObject({ through: '2026-03-10' });
});
