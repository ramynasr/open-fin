import type { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Toaster, toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkResult, BulkUndo, TransactionRow } from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import { browserAhead, renderWithReference, testId } from '@/web/lib/testing';
import { AccountTransactions } from './account-transactions';
import { partlyFound, refusal, type SentRequest, stubServer, testRow } from './testing';

const skipped = { split: 0, unchanged: 0, missing: 0 };
const checkPath = 'transactions/bulk/delete/check';
const names = ['Ferry', 'Kiosk', 'Lantern Books'];
let client: QueryClient;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The register of an account with three rows loaded out of `count`. `answer` is for the changes. */
async function show(
  answer: (request: SentRequest) => object | null = () => null,
  count = 3,
  partly = 0,
) {
  const list = {
    rows: names.map((payeeName, index) => testRow(100 + index * 10, { payeeName })),
    /** Holds back the answer to the next request for the rows. */
    delay: undefined as Promise<void> | undefined,
    /** How many of those to delete are linked to a row that stays. */
    transferSides: 0,
    /** Holds back the answer to the question before a deletion. */
    check: undefined as Promise<void> | undefined,
  };
  const sent = stubServer((request) => {
    if (request.path === checkPath) {
      const answer = { transferSides: list.transferSides };
      return list.check ? list.check.then(() => answer) : answer;
    }
    if (request.method !== 'GET') return answer(request);
    if (request.path === 'transactions/totals') return { count, partly, currencies: [] };
    const page = { items: list.rows, nextCursor: null };
    return list.delay ? list.delay.then(() => page) : page;
  });
  client = createQueryClient();
  renderWithReference(
    <>
      <AccountTransactions accountId={testId(1)} />
      <Toaster />
    </>,
    client,
  );
  await screen.findByText('Ferry');
  const changes = () => sent.filter(({ method, path }) => method !== 'GET' && path !== checkPath);
  return { list, sent, changes };
}

const select = (name: string) =>
  fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`^Select ${name},`) }));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function pick(picker: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: new RegExp(`^${picker}: `) }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
const target = (...ids: number[]) => ({ kind: 'rows', ids: ids.map(testId) });
const everything = {
  kind: 'matching',
  filter: { accountIds: [testId(1)] },
  except: [],
};
/** Opens the menu of the bar and chooses from it. */
async function choose(item: string) {
  press('More');
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}
/** Answers changes when told to, so that a test can look at the time in between. */
function held() {
  const waiting: ((response: Response) => void)[] = [];
  const answer = () =>
    new Promise<Response>((resolve) => {
      waiting.push(resolve);
    });
  return { waiting, answer };
}
const settle = (work: () => void) =>
  act(async () => {
    work();
  });
/** What takes back a change to the first row. Only the server reads it. */
const undo: BulkUndo = {
  lines: [
    {
      ids: [testId(100)],
      before: { flag: null },
      after: { flag: 'red' },
      ...{ parentId: null, transferId: null, paidOccurrenceId: null },
      ...{ addedTagIds: [], removedTagIds: [], tagIds: [], marked: [] },
    },
  ],
};
const done: BulkResult = { changed: 1, partly: 0, skipped, undo };
const bar = () => screen.queryByRole('button', { name: 'Clear selection' });

describe('the bulk bar', () => {
  it('links two rows as a transfer, and only two', async () => {
    const { changes } = await show(() => ({ id: testId(200) }));
    for (const name of names) select(name);
    press('More');
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Link as transfer' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    select('Kiosk');
    await choose('Link as transfer');
    await screen.findByText('Linked as a transfer');
    expect(changes()).toMatchObject([
      { method: 'POST', path: 'transfers', body: { lineIds: [testId(100), testId(120)] } },
    ]);

    // The same two, picked as all rows but one.
    press('Clear selection');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    select('Kiosk');
    await choose('Link as transfer');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toEqual({ lineIds: [testId(100), testId(120)] });
  });

  it('sends the ids of the rows picked, and says what was skipped and why', async () => {
    const skipped = { split: 1, unchanged: 1, missing: 0 };
    const result: BulkResult = { changed: 1, partly: 0, skipped, undo };
    const { changes } = await show(() => result);
    expect(bar()).toBeNull();
    for (const name of names) select(name);
    press('Category');
    const dialog = await screen.findByRole('dialog', { name: 'Change category' });
    expect(dialog.textContent).toContain('For 3 transactions.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change category' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Choose a category');
    expect(changes()).toEqual([]);

    await pick('Category', 'Fuel');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change category' }));
    await screen.findByText('1 transaction changed');
    expect(changes().map(({ path, body }) => [path, body])).toEqual([
      ['transactions/bulk', { target: target(100, 110, 120), changes: { categoryId: testId(14) } }],
    ]);
    screen.getByText(
      '1 split keeps its categories, which its parts have. 1 was like that already.',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The rows are still there, so the next action can follow.
    expect(bar()).toBeTruthy();
  });

  it('adds and removes tags in one step', async () => {
    const { changes } = await show(() => done);
    select('Kiosk');
    press('Tags');
    await pick('Tags to add', 'Cottage');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search: Tags to add' }), {
      key: 'Escape',
    });
    await pick('Tags to remove', 'Work');
    fireEvent.click(screen.getByText('Change tags', { selector: 'button' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({
      target: target(110),
      changes: { addTagIds: [testId(30)], removeTagIds: [testId(31)] },
    });
  });

  it('waits for a tag that is still being made', async () => {
    const made = Promise.withResolvers<object>();
    const { changes } = await show(({ path }) => (path === 'tags' ? made.promise : done));
    select('Kiosk');
    press('Tags');
    fireEvent.click(screen.getByRole('combobox', { name: /^Tags to add: / }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Search: Tags to add' }), {
      target: { value: 'Brand new' },
    });
    fireEvent.click(await screen.findByRole('option', { name: /Brand new/ }));
    const save = screen.getByText<HTMLButtonElement>('Change tags', { selector: 'button' });
    await waitFor(() => expect(save.disabled).toBe(true));
    await act(async () => made.resolve({ id: testId(99), name: 'Brand new' }));
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    const sent = () => changes().filter(({ path }) => path !== 'tags');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toMatchObject({ changes: { addTagIds: [testId(99)] } });
  });

  it('sends the query and the exceptions for all that matches, and then lets go of it', async () => {
    const { changes } = await show(() => ({ ...done, changed: 811 }), 812);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 812 matching rows');
    select('Kiosk');
    press('Mark reviewed');
    await screen.findByText('811 transactions changed');
    expect(changes()[0]?.body).toEqual({
      target: { ...everything, except: [testId(110)] },
      changes: { reviewed: true },
    });
    await waitFor(() => expect(bar()).toBeNull());
  });

  it('sends the query too when the header box ticks all there is', async () => {
    const { changes } = await show(() => ({ ...done, changed: 3 }));
    await screen.findByText('3 transactions');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Mark reviewed');
    await screen.findByText('3 transactions changed');
    expect(changes()[0]?.body).toEqual({ target: everything, changes: { reviewed: true } });
  });

  it('is for the parts that a row shows, and asks before it deletes the others too', async () => {
    const { list, changes } = await show(({ path }) =>
      path === 'transactions/bulk/delete'
        ? { ids: [testId(110)], missing: 0, transferSides: 0 }
        : { ...done, changed: 2, partly: 1 },
    );
    list.rows = list.rows.map((row, index) =>
      index === 1 ? { ...row, ...partlyFound(110) } : row,
    );
    // The list reads them after the first change.
    select('Ferry');
    press('Mark reviewed');
    await screen.findByText('part');

    select('Kiosk');
    screen.getByText('2 rows selected');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More' })).toHaveProperty('disabled', false),
    );
    await choose('Leave out of reports');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toMatchObject({ target: target(100, 111) });
    await screen.findAllByText('1 split changed only in the parts that match.');

    await choose('Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 transactions?' });
    expect(dialog.textContent).toContain(
      '1 split goes with all parts, also those that the filter does not show.',
    );
    expect(dialog.textContent).not.toContain('not loaded');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await screen.findByText('1 transaction deleted');
  });

  it('changes payee, notes and exclusions', async () => {
    const { changes } = await show(() => done);
    select('Kiosk');
    const submit = async (name: string) => {
      const dialog = await screen.findByRole('dialog', { name });
      fireEvent.click(within(dialog).getByRole('button', { name }));
      return dialog;
    };
    const isReady = () =>
      waitFor(() =>
        expect(screen.getByRole('button', { name: 'More' })).toHaveProperty('disabled', false),
      );
    await choose('Change payee');
    const payee = await submit('Change payee');
    expect(within(payee).getByRole('alert').textContent).toBe('Enter a payee');
    fireEvent.change(within(payee).getByLabelText('Payee'), { target: { value: 'Tern Cafe' } });
    await submit('Change payee');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await isReady();
    await choose('Change notes');
    const notes = await screen.findByRole('dialog', { name: 'Change notes' });
    fireEvent.change(within(notes).getByLabelText('Notes'), { target: { value: 'Ferry trip' } });
    await submit('Change notes');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    for (const item of [
      'Leave out of the plan',
      'Count in the plan',
      'Leave out of reports',
      'Count in reports',
    ]) {
      await isReady();
      await choose(item);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    }
    await waitFor(() => expect(changes()).toHaveLength(6));
    expect(changes().map(({ body }) => (body as { changes: object }).changes)).toEqual([
      { payeeName: 'Tern Cafe' },
      { notes: 'Ferry trip' },
      { excludeFromPlan: true },
      { excludeFromPlan: false },
      { excludeFromReports: true },
      { excludeFromReports: false },
    ]);
  });

  it('offers to put back what a change replaced, and says what stayed as it is', async () => {
    const { sent, changes } = await show(({ path }) =>
      path === 'transactions/bulk/undo' ? { changed: 1, stayed: 2 } : done,
    );
    select('Ferry');
    await choose('Red flag');
    await screen.findByText('1 transaction changed');
    const before = sent.length;
    press('Undo');
    await screen.findByText('2 transactions have changed again since, and stay as they are.');
    expect(changes().at(-1)).toMatchObject({ path: 'transactions/bulk/undo', body: undo });
    // The list shows it.
    await waitFor(() =>
      expect(sent.slice(before).map(({ path }) => path)).toContain('transactions'),
    );
  });

  it('undoes once when Undo is pressed twice', async () => {
    const { changes } = await show(({ path }) =>
      path === 'transactions/bulk/undo' ? { changed: 1, stayed: 0 } : done,
    );
    select('Ferry');
    await choose('Red flag');
    const button = await screen.findByRole('button', { name: 'Undo' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    expect(changes().filter(({ path }) => path === 'transactions/bulk/undo')).toHaveLength(1);
  });

  it('has nothing to undo when nothing changed', async () => {
    await show(() => ({ ...done, changed: 0, undo: { lines: [] } }));
    select('Ferry');
    await choose('Red flag');
    await screen.findByText('Nothing changed');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('keeps what was selected while an action on all that matches was on its way', async () => {
    const { waiting, answer } = held();
    await show(answer, 812);
    await screen.findByText('812 transactions');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 812 matching rows');
    press('Mark reviewed');
    await waitFor(() => expect(waiting).toHaveLength(1));
    select('Kiosk');
    await settle(() => waiting[0]?.(Response.json({ ...done, changed: 812 })));
    await screen.findByText('812 transactions changed');
    expect(screen.getByText('All matching rows selected, except 1')).toBeTruthy();
  });

  it('says that it failed also when the bar has gone meanwhile', async () => {
    const { waiting, answer } = held();
    await show(answer);
    select('Kiosk');
    press('Mark reviewed');
    await waitFor(() => expect(waiting).toHaveLength(1));
    fireEvent.change(screen.getByRole('combobox', { name: 'Search transactions' }), {
      target: { value: 'rope' },
    });
    await waitFor(() => expect(bar()).toBeNull());
    await settle(() => waiting[0]?.(refusal(422, 'business_rule', 'Not now')));
    await screen.findByText('Not now');
  });

  it('forgets the selection when the search changes', async () => {
    await show();
    select('Kiosk');
    expect(bar()).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Search transactions' }), {
      target: { value: 'rope' },
    });
    await waitFor(() => expect(bar()).toBeNull());
  });

  it('keeps rows selected that still match, and drops those that left', async () => {
    const { list, changes } = await show(() => {
      list.rows = list.rows.slice(1);
      return { ...done, changed: 2 };
    });
    select('Ferry');
    select('Kiosk');
    press('Mark reviewed');
    await waitFor(() => expect(screen.queryByText('Ferry')).toBeNull());
    expect(screen.getByText('1 row selected')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mark reviewed' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    press('Mark reviewed');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toMatchObject({ target: target(110) });
  });

  it('exports what is selected as a file, and keeps it selected', async () => {
    browserAhead();
    const files: Blob[] = [];
    const started: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => {
      files.push(file as Blob);
      return 'blob:file';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      started.push(this.download);
    });
    let isBroken = false;
    const { changes } = await show(() =>
      isBroken ? refusal(500, 'internal', 'It broke') : new Response('Date,Payee'),
    );
    select('Kiosk');
    await choose('Export as CSV');
    await screen.findByText(/^Exported to transactions-/);
    expect(started).toEqual(['transactions-2026-04-30.csv']);
    expect(await files[0]?.text()).toBe('Date,Payee');
    isBroken = true;
    await choose('Export as CSV');
    await screen.findByText('It broke');
    expect(started).toHaveLength(1);
    expect(bar()).toBeTruthy();
    expect(changes().map(({ path, body }) => [path, body])).toEqual([
      ['transactions/export', { target: target(110) }],
      ['transactions/export', { target: target(110) }],
    ]);
  });

  it('asks before it deletes all that matches, and brings back what was deleted', async () => {
    const ids = [testId(100), testId(110), testId(120)];
    const { list, changes } = await show(({ path }) => {
      const isDeletion = path === 'transactions/bulk/delete';
      list.rows = isDeletion
        ? []
        : names.map((payeeName, i) => testRow(100 + i * 10, { payeeName }));
      return isDeletion ? { ids, missing: 0, transferSides: 0 } : { changed: 3, unlinked: 0 };
    }, 5);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 5 matching rows');
    press('More');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete all 5 matching transactions?',
    });
    expect(changes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await screen.findByText('No transactions yet');
    press('Undo');
    await screen.findByText('Ferry');
    expect(changes().map(({ path, body }) => [path, body])).toEqual([
      ['transactions/bulk/delete', { target: everything }],
      ['transactions/bulk/restore', { ids }],
    ]);
    // What comes back is not selected again.
    expect(bar()).toBeNull();
  });

  it('says how many are sides of transfers whose other sides stay', async () => {
    const ids = [testId(100), testId(110), testId(120)];
    const { list, sent } = await show(() => ({ ids, missing: 0, transferSides: 5 }), 9);
    list.transferSides = 5;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 9 matching rows');
    await choose('Delete');
    const dialog = await screen.findByRole('alertdialog');
    const line = '5 are sides of transfers; their other sides stay.';
    expect(dialog.textContent).toContain(line);
    expect(sent.find(({ path }) => path === checkPath)?.body).toEqual({ target: everything });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await screen.findByText('3 transactions deleted');
    // The message goes on with where they are now.
    expect(
      screen.getByText(`${line} You can also restore them later, under Deleted.`),
    ).toBeTruthy();
  });

  it('asks first when a row picked by hand is a side, but not for both sides', async () => {
    const { list, changes } = await show(({ path }) =>
      path === 'transactions/bulk/delete'
        ? { ids: [testId(100)], missing: 0, transferSides: 1 }
        : { ...done, changed: 1 },
    );
    const linkTo = (number: number) => ({
      transfer: {
        id: testId(200),
        transactionId: testId(number),
        partId: null,
        accountId: testId(1),
        mirrorsAmount: true,
      },
    });
    list.rows = list.rows.map((row, index) => ({ ...row, ...[linkTo(110), linkTo(100)][index] }));
    list.transferSides = 1;
    // The list reads them after the first change.
    select('Ferry');
    press('Mark reviewed');
    await waitFor(() => expect(changes()).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More' })).toHaveProperty('disabled', false),
    );
    await choose('Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 1 transaction?' });
    expect(dialog.textContent).toContain('1 is a side of a transfer; its other side stays.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    select('Kiosk');
    await choose('Delete');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toEqual({ target: target(100, 110) });
  });

  it('does not ask about rows that are no longer the ones selected', async () => {
    const { list, sent, changes } = await show(() => null, 812);
    const check = Promise.withResolvers<void>();
    list.check = check.promise;
    list.transferSides = 5;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 812 matching rows');
    await choose('Delete');
    await waitFor(() => expect(sent.map(({ path }) => path)).toContain(checkPath));
    select('Kiosk');
    await settle(check.resolve);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Asked again, it is about what is selected now.
    list.check = undefined;
    list.transferSides = 4;
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await choose('Delete');
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete all matching transactions except 1?',
    });
    expect(dialog.textContent).toContain('4 are sides of transfers');
    expect(changes()).toEqual([]);
  });

  it('lets go of all that matches after the question, also when it was picked anew meanwhile', async () => {
    const { list, sent } = await show(
      () => ({ ids: [testId(100)], missing: 0, transferSides: 0 }),
      5,
    );
    const check = Promise.withResolvers<void>();
    list.check = check.promise;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all loaded rows' }));
    press('Select all 5 matching rows');
    await choose('Delete');
    await waitFor(() => expect(sent.map(({ path }) => path)).toContain(checkPath));
    // Taken out and put back: the same rows as before.
    select('Kiosk');
    select('Kiosk');
    await settle(check.resolve);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await screen.findByText('1 transaction deleted');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bar()).toBeNull();
  });

  it('deletes the rows that it asked about, also when one leaves the list meanwhile', async () => {
    const { list, changes } = await show(({ path }) =>
      path === 'transactions/bulk/delete'
        ? { ids: [testId(100), testId(110)], missing: 0, transferSides: 0 }
        : done,
    );
    list.rows = list.rows.map((row, index) =>
      index === 1 ? { ...row, ...partlyFound(110) } : row,
    );
    // The list reads them after the first change.
    select('Ferry');
    press('Mark reviewed');
    await screen.findByText('part');
    select('Kiosk');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More' })).toHaveProperty('disabled', false),
    );
    await choose('Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 transactions?' });
    // Another tab changed it, and the list refreshes when this one is looked at again.
    list.rows = list.rows.slice(1);
    await act(() => client.invalidateQueries({ queryKey: ['transactions', 'list'] }));
    await waitFor(() => expect(screen.queryByText('Ferry')).toBeNull());
    expect(dialog.textContent).toContain('Delete 2 transactions?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toEqual({ target: target(100, 111) });
  });

  it('takes deleted rows away at once, and tries again when they could not come back', async () => {
    let isOffline = true;
    const { list, changes } = await show(({ path }) => {
      if (path === 'transactions/bulk/delete') {
        return { ids: [testId(100)], missing: 0, transferSides: 0 };
      }
      return isOffline
        ? refusal(500, 'internal', 'Something went wrong')
        : { changed: 1, unlinked: 1 };
    });
    list.delay = new Promise(() => {});
    select('Ferry');
    await choose('Delete');
    await screen.findByText('1 transaction deleted');
    expect(screen.queryByText('Ferry')).toBeNull();
    expect(screen.getByText('Kiosk')).toBeTruthy();

    press('Undo');
    await screen.findByText('Something went wrong');
    isOffline = false;
    press('Try again');
    await screen.findByText(/^1 transaction came back without the link to a transfer/);
    expect(changes().slice(1)).toEqual([
      expect.objectContaining({ path: 'transactions/bulk/restore', body: { ids: [testId(100)] } }),
      expect.objectContaining({ path: 'transactions/bulk/restore', body: { ids: [testId(100)] } }),
    ]);
  });

  it('keeps the form open with what the server said when it refuses', async () => {
    await show(() => refusal(422, 'business_rule', 'That category no longer exists'));
    select('Kiosk');
    press('Category');
    await pick('Category', 'Fuel');
    const dialog = screen.getByRole('dialog', { name: 'Change category' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change category' }));
    // Said once, in the form.
    expect(await screen.findAllByText('That category no longer exists')).toHaveLength(1);
    expect(within(dialog).getByText('That category no longer exists')).toBeTruthy();
    expect(screen.getByText('1 row selected')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('Tags');
    await screen.findByRole('dialog', { name: 'Change tags' });
    expect(screen.queryByText('That category no longer exists')).toBeNull();
  });

  it('opens a form without what went wrong outside of it', async () => {
    await show(() => refusal(422, 'business_rule', 'Not now'));
    select('Kiosk');
    press('Mark reviewed');
    await screen.findByText('Not now');
    press('Category');
    const dialog = await screen.findByRole('dialog', { name: 'Change category' });
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });
});

describe('changes in the table', () => {
  const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

  it('show at once, and stay when the server agrees', async () => {
    const { waiting, answer } = held();
    const { list, changes } = await show(answer);
    fireEvent.click(within(rowOf('Kiosk')).getByTitle(/Change the category \(C\)$/));
    fireEvent.click(await screen.findByRole('option', { name: 'Fuel' }));
    await within(rowOf('Kiosk')).findByText('Fuel');
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(changes()[0]).toMatchObject({
      method: 'PATCH',
      path: `transactions/${testId(110)}`,
      body: { categoryId: testId(14) },
    });
    list.rows = list.rows.map(
      (row): TransactionRow => (row.id === testId(110) ? { ...row, categoryId: testId(14) } : row),
    );
    await settle(() => waiting[0]?.(Response.json(list.rows[1])));
    expect(within(rowOf('Kiosk')).getByText('Fuel')).toBeTruthy();
  });

  it('go back to what they were when the server refuses, without touching other rows', async () => {
    const { waiting, answer } = held();
    await show(answer);
    press('Mark as not reviewed: Kiosk');
    press('Mark as not reviewed: Ferry');
    await screen.findByRole('button', { name: 'Mark as reviewed: Kiosk' });
    await screen.findByRole('button', { name: 'Mark as reviewed: Ferry' });
    // They are sent in the order they were made.
    expect(waiting).toHaveLength(1);
    await settle(() => waiting[0]?.(refusal(422, 'business_rule', 'Not now')));
    await screen.findByText('Kiosk is not changed. Not now');
    screen.getByRole('button', { name: 'Mark as not reviewed: Kiosk' });
    // The other one is still on its way.
    screen.getByRole('button', { name: 'Mark as reviewed: Ferry' });
  });

  const tick = async (name: string) => fireEvent.click(await screen.findByRole('option', { name }));
  const isTicked = (name: string, ticked: boolean) =>
    waitFor(() =>
      expect(screen.getByRole('option', { name }).getAttribute('aria-selected')).toBe(
        String(ticked),
      ),
    );

  it('save each tag as it is ticked, in that order', async () => {
    const { waiting, answer } = held();
    const { list, changes } = await show(answer);
    fireEvent.click(within(rowOf('Kiosk')).getByTitle('Change the tags (T)'));
    await tick('Cottage');
    await isTicked('Cottage', true);
    await tick('Work');
    await isTicked('Work', true);
    await tick('Cottage');
    await isTicked('Cottage', false);
    const stored = [[testId(30)], [testId(30), testId(31)], [testId(31)]];
    for (const [index, tagIds] of stored.entries()) {
      await waitFor(() => expect(waiting).toHaveLength(index + 1));
      await settle(() => waiting[index]?.(Response.json({ ...list.rows[1], tagIds })));
    }
    expect(changes().map(({ body }) => body)).toEqual([
      { addTagIds: [testId(30)] },
      { addTagIds: [testId(31)] },
      { removeTagIds: [testId(30)] },
    ]);
  });

  it('leave alone a tag that came from elsewhere while the list was open', async () => {
    const { list, changes } = await show(() => list.rows[1] ?? null);
    const tagged = (...tagIds: string[]) => {
      list.rows = list.rows.map((row) => (row.id === testId(110) ? { ...row, tagIds } : row));
    };
    fireEvent.click(within(rowOf('Kiosk')).getByTitle('Change the tags (T)'));
    tagged(testId(30), testId(31));
    await tick('Cottage');
    // The answer to the first change brings the other one.
    await isTicked('Work', true);
    tagged(testId(31));
    await tick('Cottage');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toEqual({ removeTagIds: [testId(30)] });
  });

  it('take back only their own tag when the server refuses', async () => {
    const { waiting, answer } = held();
    await show(answer);
    fireEvent.click(within(rowOf('Kiosk')).getByTitle('Change the tags (T)'));
    await tick('Cottage');
    await tick('Work');
    await isTicked('Work', true);
    await settle(() => waiting[0]?.(refusal(422, 'business_rule', 'Not now')));
    await isTicked('Cottage', false);
    await isTicked('Work', true);
  });

  it('stay on the screen when a list asked for before them arrives after', async () => {
    const { waiting, answer } = held();
    const { list, sent } = await show(answer);
    const requests = () => sent.filter(({ path }) => path === 'transactions').length;
    let arrive = () => {};
    list.delay = new Promise((resolve) => {
      arrive = resolve;
    });
    press('Mark as not reviewed: Ferry');
    await waitFor(() => expect(waiting).toHaveLength(1));
    // It has another day by now, which can move it, so the list is asked for again.
    await settle(() => waiting[0]?.(Response.json({ ...list.rows[0], date: '2026-03-01' })));
    await waitFor(() => expect(requests()).toBe(2));
    // The list is on its way with the old rows when the next change is made.
    press('Mark as not reviewed: Kiosk');
    await screen.findByRole('button', { name: 'Mark as reviewed: Kiosk' });
    await settle(arrive);
    expect(screen.getByRole('button', { name: 'Mark as reviewed: Kiosk' })).toBeTruthy();
    await waitFor(() => expect(waiting).toHaveLength(2));
  });

  it('can be made with the keyboard', async () => {
    const { list, changes } = await show(({ body }) => {
      const [first, second, third] = list.rows as [TransactionRow, TransactionRow, TransactionRow];
      const row = { ...second, ...(body as Partial<TransactionRow>) };
      list.rows = [first, row, third];
      return row;
    });
    const grid = screen.getByRole('treegrid', { name: 'Transactions' });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    fireEvent.keyDown(grid, { key: 'r' });
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toMatchObject({
      path: `transactions/${testId(110)}`,
      body: { reviewed: false },
    });
    fireEvent.keyDown(grid, { key: 't' });
    fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Search: Tags' }), {
      key: 'Escape',
    });
    await waitFor(() => expect(document.activeElement).toBe(grid));
    fireEvent.keyDown(grid, { key: 'c' });
    await tick('Fuel');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]?.body).toEqual({ categoryId: testId(14) });
  });
});

describe('the flag of a row', () => {
  const flagOf = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^Change the flag: ${name}`) });
  beforeEach(() =>
    localStorage.setItem('openfin.columns.transactions', JSON.stringify({ flag: true })),
  );

  it('is set and taken off in its cell, and shows at once', async () => {
    const { list, changes } = await show(({ body }) => {
      const [first, ...others] = list.rows as [TransactionRow, ...TransactionRow[]];
      const row = { ...first, ...(body as Partial<TransactionRow>) };
      list.rows = [row, ...others];
      return row;
    });
    fireEvent.click(flagOf('Ferry'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Blue flag' }));
    await waitFor(() => expect(flagOf('Ferry').getAttribute('aria-label')).toMatch(/, blue flag$/));
    await waitFor(() => expect(changes()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    // With the key of the table, on its first row.
    const table = screen.getByRole('treegrid');
    fireEvent.focus(table);
    fireEvent.keyDown(table, { key: 'f' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'No flag' }));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes().map(({ method, path, body }) => [method, path, body])).toEqual([
      ['PATCH', `transactions/${testId(100)}`, { flag: 'blue' }],
      ['PATCH', `transactions/${testId(100)}`, { flag: null }],
    ]);
  });

  it('is no Tab stop of its own, like the other cells of a row', async () => {
    await show();
    expect(flagOf('Ferry').tabIndex).toBe(-1);
  });

  it('goes back to what it was when the server refuses', async () => {
    await show(() => refusal(500, 'internal', 'Something went wrong'));
    fireEvent.click(flagOf('Kiosk'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Red flag' }));
    await screen.findByText('Kiosk is not changed. Something went wrong');
    expect(flagOf('Kiosk').getAttribute('aria-label')).toMatch(/, no flag$/);
  });
});

describe('the register of one account', () => {
  it('asks for that account whatever else is filtered by, and does not name it', async () => {
    const { sent } = await show();
    expect(screen.queryByRole('columnheader', { name: 'Account' })).toBeNull();
    expect(screen.queryByText('Everyday')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Saved' })).toBeNull();
    const file = screen.getByRole('link', { name: 'Export' }).getAttribute('href');
    expect(file).toBe(`/api/transactions/export?account=${testId(1)}`);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search transactions' }), {
      target: { value: 'rope' },
    });
    await waitFor(() =>
      expect(sent.at(-1)?.query).toMatchObject({ account: testId(1), q: 'rope' }),
    );
    const search = screen.getByRole('combobox', { name: 'Search transactions' });
    fireEvent.change(search, { target: { value: 'account:everyday' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByText(/This page has one account/)).toBeTruthy();
    press('Filters');
    const panel = await screen.findByRole('dialog', { name: 'Filters' });
    expect(within(panel).queryByRole('combobox', { name: /^Account/ })).toBeNull();
    expect(within(panel).getByRole('combobox', { name: /^Category/ })).toBeTruthy();
  });
});
