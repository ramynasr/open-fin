import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PayeeItem } from '@/shared/payees';
import type { Usage } from '@/shared/records';
import { testId } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal, unused } from '../records/testing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const [fuel, bakery, northside, kiosk] = [14, 40, 41, 42].map(testId);
const payee = (id: number, name: string, rest: Partial<PayeeItem> = {}): PayeeItem => ({
  ...{ id: testId(id), name, usageCount: 0, inBin: 0, defaultCategoryId: null, lastUsed: null },
  isUsed: Boolean(rest.usageCount),
  ...rest,
});
const list = [
  payee(40, 'Harbour Bakery', {
    ...{ usageCount: 12, lastUsed: '2026-03-04' },
    defaultCategoryId: testId(11),
  }),
  payee(41, 'Northside Fuel', { usageCount: 1, lastUsed: '2026-05-06' }),
  payee(42, 'Quiet Kiosk'),
];

const open = (usage: Partial<Usage> = {}, payees: () => unknown = () => list) =>
  openPage('/settings/payees', ({ method, path }) => {
    if (method !== 'GET') return null;
    return path.endsWith('/usage') ? { ...unused, ...usage } : payees();
  });
/** The names in the order of the table. */
const names = () =>
  screen
    .getAllByRole('button', { name: /^Actions for / })
    .map((button) => button.getAttribute('aria-label')?.replace('Actions for ', ''));

it('lists payees with their category and last use, and sorts by them', async () => {
  open();
  const row = (await screen.findByText('Harbour Bakery')).closest('tr') as HTMLElement;
  expect(await within(row).findByText('Groceries')).toBeTruthy();
  expect(within(row).getByText(/Mar.*2026/)).toBeTruthy();
  const link = within(row).getByRole('link', { name: '12 transactions with Harbour Bakery' });
  expect(link.getAttribute('href')).toBe(`/transactions?payee=${bakery}`);
  expect(names()).toEqual(['Harbour Bakery', 'Northside Fuel', 'Quiet Kiosk']);
  press('Last used');
  expect(names()).toEqual(['Northside Fuel', 'Harbour Bakery', 'Quiet Kiosk']);
  press('Transactions');
  expect(names()).toEqual(['Harbour Bakery', 'Northside Fuel', 'Quiet Kiosk']);
});

it('marks a default category that is hidden', async () => {
  open({}, () => [...list, payee(43, 'Tyre Barn', { defaultCategoryId: testId(15) })]);
  const row = (await screen.findByText('Tyre Barn')).closest('tr') as HTMLElement;
  expect(await within(row).findByText('Winter')).toBeTruthy();
  expect(within(row).getByText('Hidden')).toBeTruthy();
  const other = screen.getByText('Harbour Bakery').closest('tr') as HTMLElement;
  expect(within(other).queryByText('Hidden')).toBeNull();
});

it('finds a payee whatever the space between the words', async () => {
  open();
  await screen.findByText('Harbour Bakery');
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'harbour   bak' },
  });
  expect(names()).toEqual(['Harbour Bakery']);
});

it('draws only the rows in view of thousands', async () => {
  const many = Array.from({ length: 5000 }, (_, index) => payee(100 + index, `Shop ${index}`));
  open({}, () => many);
  await screen.findByText('Shop 0');
  expect(names().length).toBeLessThan(100);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'shop 4999' },
  });
  expect(names()).toEqual(['Shop 4999']);
});

describe('after a save', () => {
  /** 5,000 payees, scrolled to the middle after the first one was active. */
  async function openInTheMiddle() {
    let rows = Array.from({ length: 5000 }, (_, index) => payee(100 + index, `Shop ${index}`));
    openPage('/settings/payees', ({ method, path, body }) => {
      if (method === 'GET') return rows;
      rows = rows.map((row) => (path.endsWith(row.id) ? { ...row, ...(body as object) } : row));
      return null;
    });
    await screen.findByText('Shop 0');
    grid().focus();
    scroll(90_000);
    await screen.findByText('Shop 2260');
  }
  const grid = () => screen.getByRole('grid', { name: 'Payees' });
  const frame = () => grid().parentElement as HTMLElement;
  function scroll(top: number) {
    frame().scrollTop = top;
    fireEvent.scroll(frame());
  }
  const active = () =>
    document
      .getElementById(grid().getAttribute('aria-activedescendant') ?? '')
      ?.querySelector('button[aria-label]')
      ?.getAttribute('aria-label');
  async function rename(from: string, to: string) {
    await act(from, 'Edit…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: to },
    });
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('leaves the focus on a row that is still there, and the arrow keys go on from it', async () => {
    await openInTheMiddle();
    await rename('Shop 2260', 'Shop 2260 b');
    const button = await screen.findByRole('button', { name: 'Actions for Shop 2260 b' });
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(active()).toBe('Actions for Shop 2260 b');
    grid().focus();
    fireEvent.keyDown(grid(), { key: 'ArrowDown' });
    expect(active()).toBe('Actions for Shop 2261');
    expect(frame().scrollTop).toBe(90_000);
  });

  it('follows a row that its new name sorts out of sight', async () => {
    await openInTheMiddle();
    const scrollTo = vi.spyOn(frame(), 'scrollTo');
    await rename('Shop 2260', 'Zebra');
    await waitFor(() => expect(document.activeElement).toBe(grid()));
    expect(scrollTo).toHaveBeenCalled();
    // Without a layout the frame does not scroll by itself.
    scroll(5000 * 40);
    await screen.findByText('Zebra');
    expect(active()).toBe('Actions for Zebra');
  });

  it('goes to the next row when the new name is out of the search', async () => {
    await openInTheMiddle();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'shop 226' } });
    await waitFor(() => expect(names()).toHaveLength(11));
    await rename('Shop 2262', 'Quay');
    await waitFor(() => expect(document.activeElement).toBe(grid()));
    expect(active()).toBe('Actions for Shop 2263');
  });

  it('leaves the focus where the owner has gone since', async () => {
    await openInTheMiddle();
    let release = () => {};
    const { fetch } = globalThis;
    await act('Shop 2260', 'Edit…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Zebra' },
    });
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        await new Promise<void>((resolve) => {
          const before = release;
          release = () => [before(), resolve()];
        });
      }
      return fetch(input, init);
    });
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    screen.getByRole('searchbox').focus();
    release();
    await waitFor(() => expect(screen.queryByText('Shop 2260')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    expect(frame().scrollTop).toBe(90_000);
  });
});

it('renames a payee and gives it a default category', async () => {
  const changes = open();
  await act('Northside Fuel', 'Edit…');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Northside' } });
  await choose(/^Default category/, /^Fuel/);
  press('Save');
  await waitFor(() =>
    expect(changes).toMatchObject([
      {
        path: `/api/payees/${northside}`,
        body: { name: 'Northside', defaultCategoryId: fuel },
      },
    ]),
  );
});

it('gives a payee with a long name a default category', async () => {
  const name = 'Long '.repeat(40).trim();
  const changes = open({}, () => [payee(43, name)]);
  await act(name, 'Edit…');
  await choose(/^Default category/, /^Fuel/);
  press('Save');
  await waitFor(() => expect(changes).toMatchObject([{ body: { name, defaultCategoryId: fuel } }]));
});

it('says how long a name can be', async () => {
  const changes = open();
  await act('Northside Fuel', 'Edit…');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'L'.repeat(201) } });
  press('Save');
  expect(await screen.findByText('Use at most 200 characters')).toBeTruthy();
  expect(changes).toEqual([]);
});

it('takes the default category away', async () => {
  const changes = open();
  await act('Harbour Bakery', 'Edit…');
  await choose(/^Default category: Groceries/, /^Uncategorised/);
  press('Save');
  await waitFor(() => expect(changes).toMatchObject([{ body: { defaultCategoryId: null } }]));
});

it('merges several into one, and leaves out what a search hides', async () => {
  const changes = open();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Quiet Kiosk' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'r' },
  });
  for (const name of ['Harbour Bakery', 'Northside Fuel']) {
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
  }
  press('Merge into one…');
  await choose(/^Payee/, /^Northside Fuel/);
  press('Merge');
  await waitFor(() =>
    expect(changes).toMatchObject([
      { path: '/api/payees/merge', body: { fromIds: [bakery], toId: northside } },
    ]),
  );
});

it('leaves out a selected row whose new name is out of the search', async () => {
  let rows = list;
  const changes = openPage('/settings/payees', ({ method, body }) => {
    if (method === 'GET') return rows;
    if (method === 'PATCH')
      rows = rows.map((row) => (row.id === bakery ? { ...row, ...(body as object) } : row));
    return null;
  });
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'r' },
  });
  for (const name of ['Harbour Bakery', 'Northside Fuel']) {
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));
  }
  await act('Harbour Bakery', 'Edit…');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
    target: { value: 'Quay Loaf' },
  });
  press('Save');
  await waitFor(() => expect(names()).toEqual(['Northside Fuel']));
  const merge = screen.getByRole<HTMLButtonElement>('button', { name: 'Merge into one…' });
  expect(merge.disabled, 'one alone').toBe(true);
  expect(screen.queryByText(/not shown/)).toBeNull();
  expect(changes).toHaveLength(1);
});

it('says that another change is lost when the owner merges instead', async () => {
  const taken = { id: northside, name: 'Northside Fuel' };
  openPage('/settings/payees', ({ method }) =>
    method === 'GET' ? list : refusal(409, 'name_taken', '“Northside Fuel” already exists', taken),
  );
  const ask = async () => {
    press('Save');
    fireEvent.click(await screen.findByRole('button', { name: 'Merge into Northside Fuel…' }));
    return (await screen.findByRole('alertdialog')).textContent;
  };
  await act('Quiet Kiosk', 'Edit…');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'northside fuel' } });
  const category = 'keeps its own default category, or takes one over if it has none.';
  expect(await ask()).toContain(`Quiet Kiosk disappears. Northside Fuel ${category} This`);
  const question = within(screen.getByRole('alertdialog'));
  fireEvent.click(question.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await choose(/^Default category/, /^Fuel/);
  expect(await ask()).toContain(
    `Northside Fuel ${category} Your other changes are not kept. This cannot be undone.`,
  );
});

it('says that rules lose what they do with a deleted payee', async () => {
  open({ rules: 1 });
  await act('Quiet Kiosk', 'Delete…');
  expect(await screen.findByText('Used by 1 rule.')).toBeTruthy();
  expect(screen.getByText(/^Rules that give this payee stop doing so/)).toBeTruthy();
  expect(screen.queryByText(/^Those transactions stay/)).toBeNull();
});

it('says what happens to the transactions of a deleted payee', async () => {
  const changes = open({ transactions: 12, rules: 2 });
  await act('Harbour Bakery', 'Delete…');
  expect(await screen.findByText('Used by 12 transactions and 2 rules.')).toBeTruthy();
  expect(screen.getByText(/^Those transactions stay\. Without a payee/)).toBeTruthy();
  press('Delete payee');
  await waitFor(() =>
    expect(changes).toMatchObject([{ method: 'DELETE', path: `/api/payees/${bakery}` }]),
  );
});

it('says it of one transaction as one', async () => {
  open({ transactions: 1 });
  await act('Northside Fuel', 'Delete…');
  expect(await screen.findByText('Used by 1 transaction.')).toBeTruthy();
  expect(screen.getByText(/^That transaction stays\. Without a payee it shows/)).toBeTruthy();
});

it('names the transactions in the bin, which come back without the payee', async () => {
  let inBin = 1;
  const told: (string | null)[] = [];
  openPage('/settings/payees', ({ method, path, query }) => {
    if (method === 'GET') return path.endsWith('/usage') ? { ...unused, inBin } : list;
    told.push(query.get('inBin'));
    if (told.length > 1) return null;
    // Another one went there while the question was open.
    inBin = 2;
    return refusal(409, 'in_use', 'Two are in the bin');
  });
  await act('Quiet Kiosk', 'Delete…');
  expect(await screen.findByText('Used by 1 transaction in the bin.')).toBeTruthy();
  expect(screen.getByText(/^1 transaction in the bin comes back without a payee/)).toBeTruthy();
  press('Delete payee');
  expect(await screen.findByText('Used by 2 transactions in the bin.')).toBeTruthy();
  expect(screen.getByText(/^2 transactions in the bin come back without a payee/)).toBeTruthy();
  press('Delete payee');
  await waitFor(() => expect(told).toEqual(['1', '2']));
});

describe('deleting several', () => {
  const select = (name: string) =>
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
  const isDisabled = (name: string) =>
    screen.getByRole('button', { name }).hasAttribute('disabled');

  it('is only for a selection without transactions', async () => {
    const rows = [...list, payee(43, 'Tyre Barn', { isUsed: true })];
    const changes = open({}, () => rows);
    await screen.findByText('Quiet Kiosk');
    select('Quiet Kiosk');
    select('Northside Fuel');
    expect(isDisabled('Delete…')).toBe(true);
    select('Northside Fuel');
    select('Tyre Barn');
    expect(isDisabled('Delete…')).toBe(false);
    press('Delete…');
    const question = within(await screen.findByRole('dialog', { name: 'Delete 2 payees?' }));
    expect(question.getByText('Quiet Kiosk, Tyre Barn')).toBeTruthy();
    expect(question.getByText(/^1 of them is still used elsewhere/)).toBeTruthy();
    fireEvent.click(question.getByRole('button', { name: 'Delete 2 payees' }));
    await waitFor(() =>
      expect(changes).toEqual([
        {
          method: 'POST',
          path: '/api/payees/delete',
          body: { ids: [kiosk, testId(43)], onlyUnused: false, usedIds: [testId(43)] },
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('names their transactions in the bin, and says so when it deletes', async () => {
    const changes = open({}, () => [...list, payee(43, 'Tyre Barn', { isUsed: true, inBin: 2 })]);
    await screen.findByText('Quiet Kiosk');
    select('Quiet Kiosk');
    select('Tyre Barn');
    press('Delete…');
    const question = within(await screen.findByRole('dialog', { name: 'Delete 2 payees?' }));
    expect(
      question.getByText(
        '2 transactions in the bin come back without a payee if you restore them.',
      ),
    ).toBeTruthy();
    fireEvent.click(question.getByRole('button', { name: 'Delete 2 payees' }));
    await waitFor(() => expect(changes).toMatchObject([{ body: { inBin: 2 } }]));
  });

  it('takes all that nothing uses at once, whatever is searched for', async () => {
    let rows = [...list, payee(43, 'Tyre Barn', { isUsed: true }), payee(44, 'Umbrella Stand')];
    const changes = openPage('/settings/payees', ({ method }) => {
      if (method === 'GET') return rows;
      rows = rows.filter(({ isUsed }) => isUsed);
      return null;
    });
    await screen.findByText('Quiet Kiosk');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'umbrella' } });
    press('Delete unused payees…');
    const question = within(await screen.findByRole('dialog', { name: 'Delete 2 unused payees?' }));
    expect(question.getByText('Quiet Kiosk, Umbrella Stand')).toBeTruthy();
    fireEvent.click(question.getByRole('button', { name: 'Delete 2 payees' }));
    const body = { ids: [kiosk, testId(44)], onlyUnused: true };
    await waitFor(() => expect(changes).toMatchObject([{ body }]));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Delete unused payees…' })).toBeNull(),
    );
  });

  it('shows what is left when one came into use meanwhile', async () => {
    let rows = [...list, payee(44, 'Umbrella Stand')];
    const message = '“Quiet Kiosk” is in use by now, so none is deleted';
    const changes = openPage('/settings/payees', ({ method }) => {
      if (method === 'GET') return rows;
      if (changes.length > 1) return null;
      rows = rows.map((row) => (row.id === kiosk ? { ...row, isUsed: true } : row));
      return refusal(409, 'in_use', message);
    });
    await screen.findByText('Quiet Kiosk');
    press('Delete unused payees…');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2 payees' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    const question = within(await screen.findByRole('dialog', { name: 'Delete 1 unused payee?' }));
    expect(question.queryByText(/^Quiet Kiosk/)).toBeNull();
    fireEvent.click(question.getByRole('button', { name: 'Delete 1 payee' }));
    await waitFor(() => expect(changes[1]?.body).toEqual({ ids: [testId(44)], onlyUnused: true }));
  });

  it('says of a chosen one that it came into use, and asks again', async () => {
    let rows = list;
    openPage('/settings/payees', ({ method }) => {
      if (method === 'GET') return rows;
      rows = list.map((row) => (row.id === kiosk ? { ...row, isUsed: true } : row));
      return refusal(409, 'in_use', 'It is in use by now');
    });
    await screen.findByText('Quiet Kiosk');
    select('Quiet Kiosk');
    press('Delete…');
    expect(await screen.findByText(/^Nothing uses it\./)).toBeTruthy();
    press('Delete 1 payee');
    expect(await screen.findByText(/^It is still used elsewhere/)).toBeTruthy();
    expect(screen.queryByText(/^Nothing uses it\./)).toBeNull();
  });

  it('says how many have a default category, which goes too', async () => {
    const defaultCategoryId = testId(11);
    open({}, () => [
      ...list,
      payee(43, 'Tyre Barn', { defaultCategoryId }),
      payee(44, 'Umbrella Stand', { defaultCategoryId }),
    ]);
    await screen.findByText('Quiet Kiosk');
    press('Delete unused payees…');
    const question = within(await screen.findByRole('dialog', { name: 'Delete 3 unused payees?' }));
    expect(question.getByText('2 of them have a default category, which goes too.')).toBeTruthy();
  });
});

it('can be tried again when it did not load', async () => {
  let isDown = true;
  open({}, () => (isDown ? refusal(400, 'broken', 'Broken') : list));
  await screen.findByText('Your payees could not load');
  isDown = false;
  press('Try again');
  expect(await screen.findByText('Quiet Kiosk')).toBeTruthy();
});
