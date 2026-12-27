import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuleOffer } from '@/shared/rule-offer';
import type { RuleConditions, RuleItem } from '@/shared/rules';
import type { TransactionRow } from '@/shared/transactions';
import { Toaster } from '@/web/components/ui/sonner';
import { letMessagesGo, renderWithReference, testId, withRestore } from '@/web/lib/testing';
import { openPage, press, refusal } from '../records/testing';
import { partlyFound, testRow } from '../transactions/testing';
import { offerRule } from './offer';

beforeEach(() => void toast.dismiss());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
letMessagesGo();

const like = 'Always categorise transactions like this as Groceries?';
const byHand = 'Always categorise “Harbour Bakery” as Groceries when you enter it?';
const looksFor = (
  field: 'original' | 'payee',
  match: 'contains' | 'exact',
  ...words: string[]
) => ({
  payee: { field, match, groups: [words] },
});
const stored = (rest: Partial<RuleItem> = {}): RuleItem => ({
  ...{ id: testId(60), name: '', enabled: true, stopProcessing: false, applyToManual: false },
  conditions: looksFor('original', 'contains', 'HB', 'QUAY'),
  actions: { categoryId: testId(14) },
  ...{ matchCount: 0, lastMatchedAt: null, problems: [], version: 'v1' },
  ...rest,
});
const added = (
  conditions: RuleConditions,
  applyToManual = false,
): Extract<RuleOffer, { kind: 'add' }> => ({
  kind: 'add',
  rule: { conditions, actions: { categoryId: testId(11) }, applyToManual, place: 'first' },
  over: [],
});
const onText = added(looksFor('original', 'contains', 'HB', 'QUAY'));
const onPayee = (applyToManual: boolean) =>
  added(looksFor('payee', 'exact', 'Harbour Bakery'), applyToManual);
/** What was offered, also when it is not on the screen yet. */
const offered = () =>
  toast
    .getToasts()
    .flatMap((one) =>
      'title' in one && /^(Always|Make)/.test(String(one.title)) ? [one.title] : [],
    );
const pages = { openRule: vi.fn(), makeRule: vi.fn() };

let client: QueryClient;

/**
 * Offers a rule for a row, where the server comes up with these, one each time it is asked and then
 * the last one again. Returns what is sent to change something.
 */
async function offer(row: TransactionRow, plans: (RuleOffer | null)[], answer?: () => Response) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const asked: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, { method = 'GET', body }: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname === '/api/rules/offer') {
      asked.push(Object.fromEntries(searchParams));
      return Response.json(plans[Math.min(asked.length, plans.length) - 1] ?? null);
    }
    if (method === 'GET') return Response.json([]);
    sent.push({ method, path, body: JSON.parse(String(body)) });
    return answer?.() ?? Response.json(stored());
  });
  client = new QueryClient();
  renderWithReference(<Toaster />, client);
  await offerRule(client, row, pages);
  return { sent, asked };
}

describe('the offer of a rule', () => {
  it('adds the rule that the server has tried, and says what is so from now on', async () => {
    const { sent, asked } = await offer(testRow(100), [onText]);
    await screen.findByText(like);
    expect(
      screen.getByText(
        'This makes a rule for bank texts with “HB QUAY”, at the top of your rules.',
      ),
    ).toBeTruthy();
    press('Always');
    await screen.findByText('Bank texts with “HB QUAY” are always Groceries from now on');
    expect(sent).toEqual([{ method: 'POST', path: '/api/rules', body: onText.rule }]);
    const about = { transactionId: testId(100), categoryId: testId(11) };
    expect(asked, 'once more before it is saved').toEqual([about, about]);
  });

  it.each([
    [true, byHand, '“Harbour Bakery” is always Groceries from now on when you enter it'],
    [
      false,
      'Always categorise “Harbour Bakery” as Groceries?',
      '“Harbour Bakery” is always Groceries from now on',
    ],
  ])('about the payee says whether it is for entries by hand: %s', async (isManual, ask, done) => {
    await offer(testRow(100), [onPayee(isManual)]);
    await screen.findByText(ask);
    const more = isManual ? ' It also files imports that come with this name.' : '';
    const makes = `This makes a rule for this payee, at the top of your rules.${more}`;
    expect(screen.getByText(makes)).toBeTruthy();
    press('Always');
    await screen.findByText(done);
  });

  it('names a rule for some amounts or accounts that will no longer decide', async () => {
    const rule = {
      name: 'Catering',
      actions: { categoryId: testId(14) },
      isLimited: true,
      isUnsure: false,
    };
    await offer(testRow(100), [{ ...onText, over: [rule] }]);
    await screen.findByText(/It wins over “Catering”, whatever the amount or account\.$/);
    await offerRule(client, testRow(100), pages);
    cleanup();
    await offer(testRow(100), [{ ...onText, over: [rule, rule, rule] }]);
    await screen.findByText(/It wins over “Catering” and 2 more, whatever/);
    await offerRule(client, testRow(100), pages);
    cleanup();
    const unsure = { ...rule, name: 'Bakers', isUnsure: true };
    await offer(testRow(100), [{ ...onText, over: [unsure, rule, unsure] }]);
    await screen.findByText(
      /It wins over “Catering”, whatever the amount or account\. It may also win over “Bakers” and 1 more, which look for a pattern in the payee\.$/,
    );
    await offerRule(client, testRow(100), pages);
    cleanup();
    await offer(testRow(100), [{ ...onText, over: [rule, { ...rule, isLimited: false }] }]);
    await screen.findByText(/your rules\. It wins over “Catering” and 1 more\.$/);
    await offerRule(client, testRow(100), pages);
    cleanup();
    await offer(testRow(100), [{ ...onText, over: [unsure] }]);
    await screen.findByText(
      /your rules\. It may win over “Bakers”, which looks for a pattern in the payee\.$/,
    );
  });

  it('changes a rule and nothing else about it, and opens it', async () => {
    const rule = stored({
      name: 'Bread',
      conditions: looksFor('original', 'contains', 'quay'),
    });
    const actions = { payeeName: 'Harbour Bakery', categoryId: testId(11) };
    const { sent } = await offer(testRow(100), [
      { kind: 'change', rule, actions, givesPayee: true, filesImports: false },
    ]);
    await screen.findByText(like);
    expect(screen.getByText(/changes your rule “Bread”, which gives this payee/)).toBeTruthy();
    press('Always');
    await screen.findByText('Your rule “Bread” now gives the category Groceries');
    const body = { actions, version: 'v1' };
    expect(sent).toEqual([{ method: 'PATCH', path: `/api/rules/${testId(60)}`, body }]);
    press('Open rule');
    expect(pages.openRule).toHaveBeenCalledWith(testId(60));
  });

  it('says that a changed rule for entries by hand files imports too, when it does', async () => {
    const conditions = looksFor('payee', 'exact', 'Harbour Bakery');
    const rule = stored({ conditions, applyToManual: true });
    const change = (filesImports: boolean): RuleOffer => ({
      ...{ kind: 'change', rule, givesPayee: false, filesImports },
      actions: { categoryId: testId(11) },
    });
    const { sent } = await offer(testRow(100), [change(true), change(false)]);
    await screen.findByText(byHand);
    const changes = 'This changes your rule for this payee.';
    screen.getByText(`${changes} It also files imports that come with this name.`);
    // Another rule files those by now, so this asks once more.
    press('Always');
    await screen.findByText(changes);
    expect(sent).toEqual([]);
  });

  it('promises nothing without a rule that does it, and leads to the form', async () => {
    const { sent } = await offer(testRow(100), [{ kind: 'form' }]);
    await screen.findByText('Make a rule for transactions like this?');
    expect(screen.queryByText(/always/i)).toBeNull();
    press('Make a rule…');
    expect(pages.makeRule).toHaveBeenCalledWith(testId(100));
    expect(sent).toEqual([]);
  });

  it('asks again when it would be another rule by now', async () => {
    const actions = { categoryId: testId(11) };
    const change: RuleOffer = {
      ...{ kind: 'change', rule: stored(), givesPayee: false, filesImports: false },
      actions,
    };
    const { sent } = await offer(testRow(100), [onText, change]);
    await screen.findByText(
      'This makes a rule for bank texts with “HB QUAY”, at the top of your rules.',
    );
    press('Always');
    await screen.findByText('This changes your rule for bank texts with “HB QUAY”.');
    expect(sent).toEqual([]);
    // The button of the first one goes with it.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Always' })).toHaveLength(1));
    press('Always');
    await waitFor(() => expect(sent).toMatchObject([{ method: 'PATCH' }]));
  });

  it('says so when the rules do it by now', async () => {
    const { sent } = await offer(testRow(100), [onText, null]);
    await screen.findByText(like);
    press('Always');
    await screen.findByText('Your rules do that already');
    expect(sent).toEqual([]);
  });

  it.each(['before it is accepted', 'before it is saved'])(
    'adds nothing to the records that a restore brings %s',
    async (moment) => {
      await offer(testRow(100), [onText]);
      await screen.findByText(like);
      const server = await withRestore();
      if (moment === 'before it is accepted') server.restore();
      else server.restoreWhileReading('/api/rules/offer');
      press('Always');
      await screen.findByText(/^Other records were restored/);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(server.changed).toEqual([]);
    },
  );

  it('can be tried again', async () => {
    let tries = 0;
    const { sent } = await offer(testRow(100), [onText], () =>
      ++tries === 1
        ? refusal(422, 'category_gone', 'That category no longer exists')
        : Response.json(stored()),
    );
    await screen.findByText(like);
    press('Always');
    await screen.findByText('That category no longer exists');
    press('Try again');
    await screen.findByText('Bank texts with “HB QUAY” are always Groceries from now on');
    expect(sent).toHaveLength(2);
  });

  it.each<[string, Partial<TransactionRow>, RuleOffer | null]>([
    ['the rules do it already', {}, null],
    ['nobody was paid', { payeeName: null }, onText],
    ['it has no category', { categoryId: null }, onText],
    // Neither has a category of its own by rights, so this is what keeps the offer away.
    ['it is split', { ...partlyFound(100), categoryId: testId(11) }, onText],
    [
      'it is linked to a transfer',
      { transfer: { transactionId: testId(101), accountId: testId(2) } as never },
      onText,
    ],
  ])('is not made when %s', async (_, row, plan) => {
    await offer(testRow(100, row), [plan]);
    expect(offered()).toEqual([]);
  });

  it('goes when the category is taken away again', async () => {
    await offer(testRow(100), [onText]);
    await screen.findByText(like);
    await offerRule(client, testRow(100, { categoryId: null }), pages);
    expect(offered()).toEqual([]);
  });

  it('takes the place of the one before, and stays', async () => {
    await offer(testRow(100), [onText]);
    await screen.findByText(like);
    await offerRule(client, testRow(101, { categoryId: testId(14) }), pages);
    const next = 'Always categorise transactions like this as Fuel?';
    await screen.findByText(next);
    await waitFor(() => expect(screen.queryByText(like)).toBeNull());
    // Longer than a message needs to fade out.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.getByText(next)).toBeTruthy();
  });
});

describe('in the register', () => {
  const row = testRow(100, { originalDescription: 'HARBOUR BAKERY', categoryId: null });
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
      if (path === '/api/rules/offer') return onPayee(false);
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

    // Rules pass over a split, so its menu has only the rest.
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Market Hall' }));
    await screen.findByRole('menu', { name: 'Actions for Market Hall' });
    expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual([
      'Link to a recurring series…',
    ]);
  });
});
