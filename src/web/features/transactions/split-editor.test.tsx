import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mostParts, type TransactionRow } from '@/shared/transactions';
import { renderWithReference, testId } from '@/web/lib/testing';
import { type SentRequest, stubServer, testPart, testRow } from './testing';
import { TransactionDialog } from './transaction-dialog';

let sent: SentRequest[];
beforeEach(() => {
  sent = stubServer(() => testRow(100));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const [groceries, fuel, transfers] = [testId(11), testId(14), testId(17)];

function open(row?: TransactionRow) {
  const onOpenChange = vi.fn();
  renderWithReference(
    <TransactionDialog open onOpenChange={onOpenChange} row={row} accountId={testId(1)} />,
  );
  return onOpenChange;
}
/** Two parts, 6.00 of groceries with a note and 3.00 of fuel. */
const split = (rest: Partial<TransactionRow> = {}) =>
  testRow(100, {
    amount: -900,
    categoryId: null,
    parts: [
      testPart(101, { amount: -600, categoryId: groceries, notes: 'Bread' }),
      testPart(102, { amount: -300, categoryId: fuel }),
    ],
    ...rest,
  });

/** What `split` was when the form opened, which goes along with a change to its parts. */
const before = {
  amountBefore: -900,
  partsBefore: [
    { id: testId(101), amount: -600 },
    { id: testId(102), amount: -300 },
  ],
};

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const picker = (label: string) => screen.getByLabelText(new RegExp(`^${label}: `));
const partRows = () =>
  within(screen.getByRole('list', { name: 'Parts' })).getAllByRole('listitem', { name: /^Part / });
const amounts = () => partRows().map((_, index) => field(`Amount of part ${index + 1}`).value);
const rest = () => within(screen.getByRole('group', { name: 'Parts' }));

async function choose(label: string, name: RegExp) {
  fireEvent.click(picker(label));
  fireEvent.click(await screen.findByRole('option', { name }));
}
async function body() {
  await waitFor(() => expect(sent).toHaveLength(1));
  return sent[0]?.body;
}

it('splits a new purchase, and puts the rest in the part that is empty', async () => {
  open();
  type('Amount', '45');
  await choose('Category', /^Groceries/);
  press('Split into parts');
  expect(screen.queryByLabelText(/^Category: /)).toBeNull();
  // The first part starts with the category that the whole had, and has the focus.
  expect(picker('Category of part 1').textContent).toContain('Groceries');
  await waitFor(() => expect(document.activeElement).toBe(picker('Category of part 1')));

  type('Amount of part 1', '30.01');
  expect(rest().getByRole('status').textContent).toMatch(/14\.99 left to assign/);
  press('Put the rest in the empty part');
  expect(amounts()).toEqual(['30.01', '14.99']);
  expect(document.activeElement).toBe(field('Amount of part 2'));
  expect(rest().getByRole('status').textContent).toMatch(/add up to -\$45\.00/);
  await choose('Category of part 2', /^Fuel/);
  press('Add transaction');
  expect(await body()).toMatchObject({
    amount: -4500,
    categoryId: null,
    parts: [
      { amount: -3001, categoryId: groceries, notes: null, tagIds: [], excludeFromPlan: false },
      { amount: -1499, categoryId: fuel },
    ],
  });
});

it('is not saved until the parts add up, and says so beside them', async () => {
  const onOpenChange = open(split());
  type('Amount of part 2', '2.50');
  press('Save');
  expect((await rest().findByRole('alert')).textContent).toMatch(/0\.50 left to assign/);
  expect(document.activeElement).toBe(field('Amount of part 2'));
  type('Amount of part 2', '+1');
  expect(rest().getByRole('alert').textContent).toMatch(/4\.00 left to assign/);
  type('Amount of part 2', '-7');
  expect(rest().getByRole('alert').textContent).toMatch(/4\.00 too much in the parts/);
  press('Add the rest to part 1');
  expect(amounts()).toEqual(['2.00', '7.00']);
  press('Save');
  expect(await body()).toEqual({
    ...before,
    parts: [
      { id: testId(101), amount: -200 },
      { id: testId(102), amount: -700 },
    ],
  });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('changes the amount together with the parts', async () => {
  open(split());
  type('Amount of part 1', '8');
  press(/^Make the amount -\$11\.00/);
  expect(field('Amount').value).toBe('11.00');
  // The button has gone, and Enter in the field saves.
  await waitFor(() => expect(document.activeElement).toBe(field('Amount')));
  press('Save');
  expect(await body()).toEqual({
    amount: -1100,
    ...before,
    parts: [
      { id: testId(101), amount: -800 },
      { id: testId(102), amount: -300 },
    ],
  });
});

it('sends nothing about parts that were not changed', async () => {
  open(split());
  fireEvent.change(screen.getByLabelText('Notes', { selector: 'textarea' }), {
    target: { value: 'Big shop' },
  });
  press('Save');
  expect(await body()).toEqual({ notes: 'Big shop' });
});

it('adds and removes parts, and keeps the focus among them', async () => {
  open(split());
  expect(button('Remove part 1').disabled).toBe(true);
  press('Add a part');
  await waitFor(() => expect(document.activeElement).toBe(picker('Category of part 3')));
  press('Add a part');
  press('Remove part 1');
  await waitFor(() => expect(document.activeElement).toBe(picker('Category of part 1')));
  expect(partRows()).toHaveLength(3);
  expect(amounts()).toEqual(['3.00', '', '']);
  press('Share the rest among 2 parts');
  expect(amounts()).toEqual(['3.00', '3.00', '3.00']);
  press('Save');
  const blank = { categoryId: null, notes: null, tagIds: [] };
  expect(await body()).toMatchObject({
    parts: [
      { id: testId(102), amount: -300 },
      { ...blank, amount: -300 },
      { ...blank, amount: -300 },
    ],
  });
});

it('asks for the amount of each part', async () => {
  open(split());
  press('Add a part');
  press('Save');
  expect(await screen.findByText('Enter an amount')).toBeTruthy();
  expect(sent).toEqual([]);
});

it('gives a part its own notes and exclusions, and those of a transfer category', async () => {
  open(split());
  // Part 1 has a note, so what it has besides a category and an amount shows already.
  expect(field('Notes of part 1').value).toBe('Bread');
  expect(screen.queryByLabelText('Notes of part 2')).toBeNull();
  press('Tags, notes and exclusions of part 2');
  type('Notes of part 2', 'For the drive');
  await choose('Category of part 2', /^Transfers/);
  const isOut = (from: string, part: number) =>
    screen
      .getByRole('switch', { name: `Leave this part out of ${from}: part ${part}` })
      .getAttribute('aria-checked');
  expect([isOut('the plan', 2), isOut('reports', 2)]).toEqual(['true', 'true']);
  fireEvent.click(within(partRows()[1] as HTMLElement).getByText('Leave this part out of reports'));
  press('Save');
  expect(await body()).toEqual({
    ...before,
    parts: [
      { id: testId(101), amount: -600 },
      {
        id: testId(102),
        amount: -300,
        categoryId: transfers,
        notes: 'For the drive',
        excludeFromPlan: true,
        excludeFromReports: false,
      },
    ],
  });
});

it('makes a split whole again, with the category of its first part', async () => {
  open(split());
  press('Remove the split');
  expect(picker('Category').textContent).toContain('Groceries');
  await waitFor(() => expect(document.activeElement).toBe(picker('Category')));
  press('Save');
  expect(await body()).toEqual({ categoryId: groceries, parts: [], ...before });
});

it('takes back the exclusions of a transfer when that is split', async () => {
  const both = ['excludeFromPlan', 'excludeFromReports'] as const;
  open(
    testRow(100, {
      amount: -900,
      categoryId: transfers,
      excludeFromPlan: true,
      excludeFromReports: true,
      derivedExclusions: [...both],
    }),
  );
  press('Split into parts');
  type('Amount of part 1', '5');
  press('Put the rest in the empty part');
  press('Save');
  expect(await body()).toMatchObject({
    categoryId: null,
    excludeFromPlan: false,
    parts: [
      { amount: -500, categoryId: transfers, excludeFromPlan: true, excludeFromReports: true },
      { amount: -400, categoryId: null, excludeFromPlan: false, excludeFromReports: false },
    ],
  });
});

it('keeps a part whose other side is in a split too, and lets the others change', async () => {
  const transfer = {
    id: testId(200),
    transactionId: testId(103),
    partId: testId(104),
    accountId: testId(2),
    mirrorsAmount: true,
  };
  const row = split();
  const [first, second] = row.parts;
  if (!first || !second) throw new Error('It is not split');
  open({ ...row, parts: [{ ...first, transfer }, second] });
  expect(field('Amount of part 1').readOnly).toBe(true);
  expect(screen.getByText(/^Linked to the transfer in Old savings/)).toBeTruthy();
  expect(button('Remove part 1').disabled).toBe(true);
  type('Amount', '10');
  expect(button('Add the rest to part 1').disabled).toBe(true);
  press('Add the rest to part 2');
  expect(amounts()).toEqual(['6.00', '4.00']);
  cleanup();
  // An amount that the other side does not follow is free.
  const free = { ...transfer, mirrorsAmount: false };
  open({ ...row, parts: [{ ...first, transfer: free }, second] });
  expect(field('Amount of part 1').readOnly).toBe(false);
  expect(screen.getByText(/so each keeps its own/)).toBeTruthy();
});

it('cannot split one side of a transfer', () => {
  const transfer = {
    id: testId(200),
    transactionId: testId(101),
    partId: null,
    accountId: testId(2),
    mirrorsAmount: true,
  };
  open(testRow(100, { transfer }));
  expect(screen.queryByRole('button', { name: 'Split into parts' })).toBeNull();
});

it('keeps a transfer that counts in the reports counting when it is split, and shows it', async () => {
  open(testRow(100, { amount: -7000, categoryId: transfers, excludeFromPlan: true }));
  press('Split into parts');
  // Not both exclusions of a transfer are on, so they are in view.
  expect(
    screen
      .getByRole('switch', { name: 'Leave this part out of reports: part 1' })
      .getAttribute('aria-checked'),
  ).toBe('false');
  type('Amount of part 1', '40');
  press('Put the rest in the empty part');
  press('Save');
  expect(await body()).toMatchObject({
    categoryId: null,
    parts: [
      { amount: -4000, categoryId: transfers, excludeFromPlan: true, excludeFromReports: false },
      { amount: -3000, excludeFromPlan: false, excludeFromReports: false },
    ],
  });
});

it('gives the whole the exclusions of its first part when that is a transfer', async () => {
  const [first, second] = split().parts;
  if (!first || !second) throw new Error('It is not split');
  const counts = { ...first, categoryId: transfers, excludeFromPlan: true };
  open(split({ parts: [counts, second] }));
  press('Remove the split');
  press('Save');
  expect(await body()).toEqual({
    categoryId: transfers,
    excludeFromPlan: true,
    excludeFromReports: false,
    parts: [],
    ...before,
  });
});

it('sends the tags of a part that were added and removed, and not those it has', async () => {
  const [first, second] = split().parts;
  if (!first || !second) throw new Error('It is not split');
  open(split({ parts: [{ ...first, tagIds: [testId(30)] }, second] }));
  await choose('Tags of part 1', /^Work/);
  fireEvent.click(await screen.findByRole('option', { name: /^Cottage/ }));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
  press('Save');
  expect(await body()).toEqual({
    ...before,
    parts: [
      { id: first.id, amount: -600, addTagIds: [testId(31)], removeTagIds: [testId(30)] },
      { id: second.id, amount: -300 },
    ],
  });
});

it('says that a part goes for good with what it has, before that is saved', () => {
  open(split());
  press('Add a part');
  expect(screen.queryByText(/for good/)).toBeNull();
  press('Remove part 1');
  expect(screen.getByText(/^Saving deletes 1 part for good/)).toBeTruthy();
  press('Remove the split');
  expect(screen.getByText(/^Saving deletes 2 parts for good/)).toBeTruthy();
});

describe('money in that is split', () => {
  const income = { amount: 10_000, parts: [{ amount: 6000 }, { amount: 4000 }] };
  /** Presses the button for the direction, as before there is an amount. */
  const turn = (name: string) =>
    fireEvent.click(
      within(field(name).parentElement as HTMLElement).getByRole('button', { name: /^Money / }),
    );
  const typeParts = () => {
    type('Amount of part 1', '60');
    type('Amount of part 2', '40');
  };

  it('has its parts go the same way when the amount is entered first', async () => {
    open();
    press('Split into parts');
    type('Amount', '+100');
    typeParts();
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('turns the parts around when the amount is entered last', async () => {
    open();
    press('Split into parts');
    typeParts();
    type('Amount', '+100');
    expect(rest().getByRole('status').textContent).toMatch(/add up to \$100\.00/);
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('knows the direction that was chosen before there is an amount', async () => {
    open();
    turn('Amount');
    press('Split into parts');
    typeParts();
    press(/^Make the amount \$100\.00/);
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('turns the parts around with the whole', async () => {
    open();
    type('Amount', '100');
    press('Split into parts');
    typeParts();
    turn('Amount');
    expect(rest().getByRole('status').textContent).toMatch(/add up to \$100\.00/);
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('turns the one part that is filled in around, before the rest goes in the other', async () => {
    open();
    type('Amount', '100');
    press('Split into parts');
    type('Amount of part 1', '60');
    turn('Amount');
    press('Put the rest in the empty part');
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('turns the parts around when a direction is chosen after them, without an amount', async () => {
    open();
    press('Split into parts');
    typeParts();
    turn('Amount');
    press(/^Make the amount \$100\.00/);
    press('Add transaction');
    expect(await body()).toMatchObject(income);
  });

  it('leaves parts that go both ways alone, and says when a total would turn the whole', async () => {
    const [bread, back] = split().parts;
    if (!bread || !back) throw new Error('It is not split');
    open(split({ amount: -500, parts: [bread, { ...back, amount: 100 }] }));
    expect(screen.queryByText(/^This turns/)).toBeNull();
    turn('Amount');
    expect(rest().getByRole('status').textContent).toMatch(/10\.00 left to assign/);
    const make = button(/^Make the amount -\$5\.00/);
    expect(make.getAttribute('aria-describedby')).toBe(
      screen.getByText('This turns money in into money out.').id,
    );
    fireEvent.click(make);
    // The parts are right for that, so they stay.
    expect(screen.queryByText(/^This turns/)).toBeNull();
    expect(amounts()).toEqual(['6.00', '1.00']);
    expect(rest().getByRole('status').textContent).toMatch(/add up to -\$5\.00/);
  });

  it('leaves a part alone that is linked to a transfer', () => {
    const [first, second] = split().parts;
    if (!first || !second) throw new Error('It is not split');
    const transfer = {
      id: testId(200),
      transactionId: testId(103),
      partId: null,
      accountId: testId(2),
      mirrorsAmount: true,
    };
    open(split({ parts: [{ ...first, transfer }, second] }));
    turn('Amount');
    expect(rest().getByRole('status').textContent).toMatch(/12\.00 left to assign/);
  });
});

it('cannot be removed while a part is linked to a transfer, and says why', () => {
  const [first, second] = split().parts;
  if (!first || !second) throw new Error('It is not split');
  const transfer = {
    id: testId(200),
    transactionId: testId(103),
    partId: null,
    accountId: testId(2),
    mirrorsAmount: true,
  };
  open(split({ parts: [first, { ...second, transfer }] }));
  const remove = button('Remove the split');
  expect(remove.disabled).toBe(true);
  const reason = document.getElementById(remove.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe(
    'A part is linked to a transfer. Unlink that first to remove the split.',
  );
});

it('stops at the most parts that can be saved', { timeout: 30_000 }, () => {
  const parts = Array.from({ length: mostParts - 1 }, (_, index) =>
    testPart(1000 + index, { amount: -1 }),
  );
  open(split({ amount: 1 - mostParts, parts }));
  press('Add a part');
  expect(button('Add a part').disabled).toBe(true);
  expect(screen.getByText('A split has at most 200 parts.')).toBeTruthy();
});

it('opens what is wrong in a part that is closed', async () => {
  open(split());
  press('Tags, notes and exclusions of part 1');
  press('Tags, notes and exclusions of part 2');
  type('Notes of part 2', 'x'.repeat(2001));
  press('Tags, notes and exclusions of part 2');
  expect(screen.queryByLabelText('Notes of part 2')).toBeNull();
  press('Save');
  expect(await screen.findByText('Use at most 2000 characters')).toBeTruthy();
  expect(document.activeElement).toBe(field('Notes of part 2'));
  // Also when it was closed again without a change.
  press('Tags, notes and exclusions of part 2');
  press('Save');
  expect(await screen.findByText('Use at most 2000 characters')).toBeTruthy();
  expect(sent).toEqual([]);
});
