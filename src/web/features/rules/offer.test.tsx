import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuleItem } from '@/shared/rules';
import type { TransactionRow } from '@/shared/transactions';
import { Toaster } from '@/web/components/ui/sonner';
import { renderWithReference, testId } from '@/web/lib/testing';
import { openPage, press, refusal } from '../records/testing';
import { partlyFound, testRow } from '../transactions/testing';
import { offerRule } from './offer';

beforeEach(() => void toast.dismiss());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const always = 'Always categorise “Harbour Bakery” as Groceries?';
const forBakery = (rest: Partial<RuleItem> = {}): RuleItem => ({
  ...{ id: testId(60), name: '', enabled: true, stopProcessing: false, applyToManual: false },
  conditions: { payee: { field: 'payee', match: 'exact', groups: [['harbour bakery']] } },
  actions: { categoryId: testId(14), reviewed: true },
  ...{ matchCount: 0, lastMatchedAt: null, problems: [] },
  ...rest,
});
/** The bank names the payee as the app does, or else a rule for it looks for the bank's text. */
const fromBank = { originalDescription: 'HARBOUR BAKERY' };
const onText = { originalDescription: 'HB 0231 QUAY' };
/** What was offered, also when it is not on the screen yet. */
const offered = () =>
  toast
    .getToasts()
    .flatMap((one) =>
      'title' in one && String(one.title).startsWith('Always') ? [one.title] : [],
    );
const openRule = vi.fn();

let client: QueryClient;

/** Offers a rule for a row, with these rules there already. Returns what is sent. */
async function offer(row: TransactionRow, rules: RuleItem[] = [], answer?: () => Response) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const { method = 'GET', body } = init;
    if (method === 'GET') return Response.json(rules);
    sent.push({ method, path, body: JSON.parse(String(body)) });
    return answer?.() ?? Response.json(forBakery());
  });
  client = new QueryClient();
  renderWithReference(<Toaster />, client);
  await offerRule(client, row, openRule);
  return sent;
}

describe('the offer of a rule', () => {
  it('adds a rule for the payee, above the others', async () => {
    const sent = await offer(testRow(100, fromBank));
    expect(await screen.findByText(always)).toBeTruthy();
    press('Always');
    await screen.findByText('“Harbour Bakery” is always Groceries from now on');
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/rules',
        body: {
          conditions: { payee: { field: 'payee', match: 'exact', groups: [['Harbour Bakery']] } },
          actions: { categoryId: testId(11) },
          ...{ applyToManual: false, place: 'first' },
        },
      },
    ]);
  });

  it('changes the rule for that payee when there is one', async () => {
    const sent = await offer(testRow(100), [forBakery({ enabled: false })]);
    await screen.findByText(always);
    press('Always');
    await waitFor(() => expect(sent).toHaveLength(2));
    const actions = { categoryId: testId(11), reviewed: true };
    const path = `/api/rules/${testId(60)}`;
    expect(sent).toEqual([
      // It was entered by hand, so the rule has to look there too.
      { method: 'PATCH', path, body: { actions, applyToManual: true, enabled: true } },
      { method: 'POST', path: `${path}/move`, body: { after: null } },
    ]);
  });

  it('still knows that rule after the payee was renamed, but not one for others too', async () => {
    const groups = (names: string[]) => ({
      payee: { field: 'payee' as const, match: 'exact' as const, groups: names.map((n) => [n]) },
    });
    const right = { actions: { categoryId: testId(11) } };
    await offer(testRow(100, fromBank), [
      forBakery({ conditions: groups(['Old bakery 12', 'HARBOUR BAKERY']), ...right }),
    ]);
    expect(offered()).toEqual([]);
    cleanup();
    await offer(testRow(100, fromBank), [
      forBakery({ conditions: groups(['Northside Fuel', 'Harbour Bakery']) }),
    ]);
    await screen.findByText(always);
    expect(screen.getByText('This makes a rule for this payee.')).toBeTruthy();
  });

  it('can be tried again', async () => {
    let tries = 0;
    const sent = await offer(testRow(100, fromBank), [], () =>
      ++tries === 1
        ? refusal(422, 'category_gone', 'That category no longer exists')
        : Response.json(forBakery()),
    );
    await screen.findByText(always);
    press('Always');
    await screen.findByText('That category no longer exists');
    press('Try again');
    await screen.findByText('“Harbour Bakery” is always Groceries from now on');
    expect(sent).toHaveLength(2);
  });

  it.each<[string, Partial<TransactionRow>, RuleItem[]]>([
    ['the rule is there', fromBank, [forBakery({ actions: { categoryId: testId(11) } })]],
    ['nobody was paid', { payeeName: null }, []],
    ['it has no category', { categoryId: null }, []],
    // Neither has a category of its own by rights, so this is what keeps the offer away.
    ['it is split', { ...partlyFound(100), categoryId: testId(11) }, []],
    [
      'it is linked to a transfer',
      { transfer: { transactionId: testId(101), accountId: testId(2) } as never },
      [],
    ],
  ])('is not made when %s', async (_, row, rules) => {
    await offer(testRow(100, row), rules);
    expect(offered()).toEqual([]);
  });

  it('changes the rule that gives the payee its name, and opens it', async () => {
    const naming = forBakery({
      name: 'Bread',
      conditions: { payee: { field: 'original', match: 'contains', groups: [['quay']] } },
      actions: { payeeName: 'Harbour Bakery', categoryId: testId(14) },
    });
    const sent = await offer(testRow(100, onText), [naming]);
    await screen.findByText(always);
    expect(screen.getByText(/changes your rule “Bread”/)).toBeTruthy();
    press('Always');
    await screen.findByText('Your rule “Bread” now gives the category Groceries');
    const actions = { payeeName: 'Harbour Bakery', categoryId: testId(11) };
    expect(sent).toEqual([
      { method: 'PATCH', path: `/api/rules/${testId(60)}`, body: { actions } },
    ]);
    press('Open rule');
    expect(openRule).toHaveBeenCalledWith(testId(60));
  });

  it('looks for the bank’s text when that is not the payee, and says so', async () => {
    const sent = await offer(testRow(100, onText));
    await screen.findByText(always);
    expect(screen.getByText('This makes a rule for bank texts with “HB QUAY”.')).toBeTruthy();
    press('Always');
    const text = 'Bank texts with “HB QUAY” are always Groceries from now on';
    await screen.findByText(text);
    expect(sent[0]?.body).toMatchObject({
      conditions: { payee: { field: 'original' } },
      place: 'first',
    });
  });

  it('goes when the category is taken away again', async () => {
    await offer(testRow(100, fromBank));
    await screen.findByText(always);
    await offerRule(client, testRow(100, { ...fromBank, categoryId: null }), openRule);
    expect(offered()).toEqual([]);
  });

  it('takes the place of the one before, and stays', async () => {
    await offer(testRow(100, fromBank));
    await screen.findByText(always);
    await offerRule(client, testRow(101, { ...fromBank, categoryId: testId(14) }), openRule);
    await screen.findByText('Always categorise “Harbour Bakery” as Fuel?');
    await waitFor(() => expect(screen.queryByText(always)).toBeNull());
    // Longer than a message needs to fade out.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.getByText('Always categorise “Harbour Bakery” as Fuel?')).toBeTruthy();
  });

  it('does not take a rule with more conditions for the one of that payee', async () => {
    const conditions = { ...forBakery().conditions, accountIds: [testId(1)] };
    await offer(testRow(100, fromBank), [forBakery({ conditions })]);
    await screen.findByText(always);
    expect(screen.getByText('This makes a rule for this payee.')).toBeTruthy();
  });
});

describe('in the register', () => {
  const row = testRow(100, { ...fromBank, categoryId: null });
  const openRegister = (rows: TransactionRow[]) =>
    openPage('/transactions', ({ method, path, body }) => {
      if (method === 'PATCH') {
        rows = rows.map((row, index) => (index === 0 ? { ...row, ...(body as object) } : row));
        return rows[0] ?? null;
      }
      if (path === '/api/transactions') return { items: rows, nextCursor: null };
      if (path === '/api/transactions/totals') {
        return { count: rows.length, partly: 0, currencies: [] };
      }
      if (path === '/api/rules/preview') {
        const counts = { matched: 0, changed: 0, partly: 0, kept: 0, unchanged: 0 };
        return { ...counts, token: '', samples: [], slowRuleIds: [] };
      }
      return [];
    });

  it('comes after another category is chosen, and goes when there is none', async () => {
    openRegister([row]);
    const cell = { name: 'Uncategorised' };
    fireEvent.click(await screen.findByRole('button', cell, { timeout: 20_000 }));
    fireEvent.click(await screen.findByRole('option', { name: /Fuel/ }));
    expect(await screen.findByText('Always categorise “Harbour Bakery” as Fuel?')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Always' });
    button.focus();
    fireEvent.click(button);
    const table = screen.getByRole('treegrid', { name: 'Transactions' });
    expect(document.activeElement).toBe(table);
    await screen.findByText('“Harbour Bakery” is always Fuel from now on');
    await waitFor(() => expect(screen.queryByText(/^Always categorise/)).toBeNull());
    expect(document.activeElement, 'also once the message is gone').toBe(table);
  });

  it('goes when that is taken back, before anyone says yes', async () => {
    openRegister([row]);
    const change = async (from: string, to: RegExp) => {
      fireEvent.click(await screen.findByRole('button', { name: from }));
      fireEvent.click(await screen.findByRole('option', { name: to }));
    };
    await change('Uncategorised', /Fuel/);
    await waitFor(() => expect(offered()).toHaveLength(1));
    await change('Fuel', /^Uncategorised/);
    // By itself it goes after ten seconds.
    await waitFor(() => expect(offered()).toEqual([]), { timeout: 5000 });
  });

  it('opens the form for a rule like a row with M, but not for a split', async () => {
    openRegister([
      { ...row, categoryId: testId(11) },
      testRow(110, { ...partlyFound(110), payeeName: 'Market Hall' }),
    ]);
    const table = await screen.findByRole(
      'treegrid',
      { name: 'Transactions' },
      { timeout: 20_000 },
    );
    await screen.findByText('Harbour Bakery');
    fireEvent.focus(table);
    fireEvent.keyDown(table, { key: 'Home' });
    fireEvent.keyDown(table, { key: 'm' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Create rule/ }));
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('HARBOUR BAKERY');
    expect(screen.getByLabelText<HTMLInputElement>('Rename the payee to').value).toBe(
      'Harbour Bakery',
    );
    expect(screen.getByRole('combobox', { name: 'Category: Groceries' })).toBeTruthy();
    // The menu is gone by now, and has not taken the focus out of the form.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement?.closest('[role=dialog]')).toBeTruthy();
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(table));

    expect(screen.queryByRole('button', { name: 'Actions for Market Hall' })).toBeNull();
  });
});
