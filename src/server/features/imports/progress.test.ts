import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, settings } from '../../../db/schema/index.ts';
import type { AccountDetail, AccountKind } from '../../../shared/accounts.ts';
import { addDays } from '../../../shared/dates.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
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

const read = async (id = accountId) => {
  const response = await app.request(`/api/accounts/${id}`);
  return ((await response.json()) as AccountDetail).account.imported;
};
/** Imports a file that covers the days up to this one. */
async function save(through: string) {
  const file = statement([['T1', '2026-03-02', '-4.75', 'CAFE']]);
  const { id } = await upload(file.replace('<DTEND>20260331', `<DTEND>${through}`));
  await confirm(id);
  return (await commit(id)).id;
}

it('follows what is imported and undone, also by a file without new rows', async () => {
  expect(await read()).toBeNull();
  await save('20260310');
  expect(await read()).toMatchObject({ through: '2026-03-10', state: 'fine' });
  const second = await save('20260331');
  expect(await read()).toMatchObject({ through: '2026-03-31', until: '2026-06-29' });
  await undo(second);
  expect(await read()).toMatchObject({ through: '2026-03-10' });
});

describe('a reminder that the owner dismissed', () => {
  const dismiss = async (through: string, id = accountId) =>
    (await requester(app, '/api/imports')('PUT', `/reminders/${id}`, { through })).status;
  const goTo = (year: number, month: number, day: number) =>
    vi.setSystemTime(new Date(year, month - 1, day, 12));

  it('does not come back, on any day', async () => {
    await save('20260331');
    goTo(2026, 6, 20);
    expect(await read()).toMatchObject({ state: 'soon' });
    expect(await dismiss('2026-03-31')).toBe(204);
    expect(await read()).toMatchObject({ through: '2026-03-31', state: 'fine' });
    // Nor as the later one, which says that days may be missing.
    for (const year of [2026, 2027, 2040]) {
      goTo(year, 12, 31);
      expect(await read()).toMatchObject({ state: 'fine' });
    }
  });

  it('can come again for what is imported after it', async () => {
    await save('20260331');
    goTo(2026, 8, 1);
    await dismiss('2026-03-31');
    const next = await save('20260731');
    expect(await read()).toMatchObject({ through: '2026-07-31', state: 'fine' });
    goTo(2026, 10, 20);
    expect(await read()).toMatchObject({ state: 'soon' });
    goTo(2026, 12, 1);
    expect(await read()).toMatchObject({ state: 'late' });
    // Undoing that import brings back the days of before, and not their reminder.
    await undo(next);
    expect(await read()).toMatchObject({ through: '2026-03-31', state: 'fine' });
  });

  it('is only that of its account, and of what was shown', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    db.update(accounts).set({ importedThrough: '2026-03-31' }).run();
    goTo(2026, 8, 1);
    await dismiss('2026-03-31', other);
    expect([(await read())?.state, (await read(other))?.state]).toEqual(['late', 'fine']);
    // An open page can be older than the last import, and no day to come is dismissed.
    await dismiss('2026-02-28');
    expect((await read())?.state).toBe('late');
    await dismiss('2030-01-01');
    db.update(accounts).set({ importedThrough: '2026-04-15' }).run();
    expect((await read())?.state).toBe('late');
  });

  it('is refused for an account that is not there, and forgotten with one that goes', async () => {
    expect(await dismiss('2026-03-31', '019b0000-0000-7000-8000-000000000000')).toBe(404);
    const other = addAccount(db, { name: 'Other' }).id;
    db.update(accounts).set({ importedThrough: '2026-03-31' }).run();
    await dismiss('2026-03-31', other);
    db.delete(accounts).where(eq(accounts.id, other)).run();
    await dismiss('2026-03-31');
    const stored = db.select().from(settings).all();
    expect(stored.map(({ value }) => value)).toEqual([{ [accountId]: '2026-03-31' }]);
  });
});
