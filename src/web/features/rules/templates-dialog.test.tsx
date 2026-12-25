import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuleTemplate, TemplateKey } from '@/shared/rule-templates';
import type { RuleItem } from '@/shared/rules';
import { testId } from '@/web/lib/testing';
import { openPage, press, refusal } from '../records/testing';

afterEach(() => {
  // Messages outlive the page.
  toast.dismiss();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const starts = (text: string): RuleTemplate['conditions'] => ({
  payee: { field: 'original', match: 'starts_with', groups: [[text]] },
  amount: { direction: 'out' },
});
const template = (
  key: TemplateKey,
  name: string,
  rest: Partial<RuleTemplate> = {},
): RuleTemplate => ({
  ...{ key, name, example: `${name.toUpperCase()} TEAL`, conditions: starts(name) },
  ...{ actions: { addNote: name }, leftOut: null, matched: 0, payees: [], ruleId: null },
  ...rest,
});
const rule = (id: number, name: string): RuleItem => ({
  ...{ id: testId(id), name, enabled: true, stopProcessing: false, applyToManual: false },
  ...{ conditions: starts(name), actions: { addNote: name }, matchCount: 0, lastMatchedAt: null },
  ...{ problems: [], version: `v${id}` },
});
const all = [
  template('pay', 'Pay', { matched: 1200, actions: { categoryId: testId(16) } }),
  template('mortgage', 'Mortgage', { leftOut: { name: 'Mortgage', why: 'gone' } }),
  template('bank_fee', 'Fees', { leftOut: { name: 'Account fees', why: 'hidden' }, matched: 1 }),
  template('bill_payment', 'Bills', { ruleId: testId(60) }),
];

/** Opens the page and the dialog. `stored` can be changed as the server would. */
async function open(
  answerPost: (keys: TemplateKey[]) => unknown,
  stored = { rules: [rule(60, 'My bills')], templates: all },
) {
  const sent = openPage('/settings/rules', ({ method, path, body }) => {
    if (method === 'POST') return answerPost((body as { keys: TemplateKey[] }).keys);
    return path === '/api/rules/templates' ? stored.templates : stored.rules;
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add from templates…' }));
  await screen.findByRole('list', { name: 'Templates' });
  return sent;
}
const item = (name: string) => {
  const found = screen
    .getAllByRole('listitem')
    .find((one) => within(one).queryByText(name, { exact: true }));
  if (!found) throw new Error(`No template ${name}`);
  return within(found);
};
const pick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }));

it('says what each would do and find, with none picked', async () => {
  const sent = await open(() => null);
  for (const box of screen.getAllByRole('checkbox')) {
    expect(box.getAttribute('aria-checked')).toBe('false');
  }
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add rules' }).disabled).toBe(true);
  expect(item('Pay').getByText('Category: Pay')).toBeTruthy();
  expect(item('Pay').getByText('Bank text starts with “Pay”, and money out')).toBeTruthy();
  expect(item('Pay').getByText('For example: PAY TEAL')).toBeTruthy();
  expect(item('Pay').getByText('Finds 1,200 transactions so far')).toBeTruthy();
  expect(item('Mortgage').getByText('Finds no transaction so far')).toBeTruthy();
  expect(item('Mortgage').getByText(/^You have no category “Mortgage”, so/)).toBeTruthy();
  expect(item('Fees').getByText(/^Your category “Account fees” is hidden, so/)).toBeTruthy();
  expect(sent).toEqual([]);
});

it('says which payee the rule takes from the example', async () => {
  const actions = { payeeFromText: true, addNote: 'Bill' } as const;
  const templates = [
    template('bill_payment', 'Bills', {
      ...{ actions, example: 'BILLS COPPER KITE 0042' },
      ...{ matched: 2, payees: ['Studio', 'Mossy Pine'] },
    }),
    template('pay', 'Pay', { actions, example: 'PAY 0042' }),
  ];
  await open(() => null, { rules: [], templates });
  expect(item('Bills').getByText('Payee: from the rest of the text · Note: Bill')).toBeTruthy();
  const example = 'For example: BILLS COPPER KITE 0042 gives the payee “Copper Kite”';
  expect(item('Bills').getByText(example)).toBeTruthy();
  const names = 'Payees it takes from them, for example: Studio, Mossy Pine';
  expect(item('Bills').getByText(names)).toBeTruthy();
  expect(item('Pay').getByText('For example: PAY 0042')).toBeTruthy();
  expect(item('Pay').queryByText(/^Payees it takes/)).toBeNull();
});

it('shows one that is a rule already as added, and does not offer it', async () => {
  await open(() => null);
  expect(item('Bills').getByText('Added')).toBeTruthy();
  expect(item('Bills').getByText('Your rule “My bills” looks for this.')).toBeTruthy();
  expect(item('Bills').queryByRole('checkbox')).toBeNull();
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});

it('adds those that are picked with one request, also after a double press', async () => {
  const stored = { rules: [] as RuleItem[], templates: all.slice(0, 3) };
  let finish = () => {};
  const sent = await open(async (keys) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    stored.rules = [rule(61, 'Pay'), rule(62, 'Fees')];
    expect(keys).toHaveLength(2);
    return stored.rules;
  }, stored);
  pick('Pay');
  pick('Mortgage');
  pick('Fees');
  pick('Mortgage');
  press('Add 2 rules');
  press('Add 2 rules');
  await waitFor(() => expect(sent).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
  finish();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent).toEqual([
    { method: 'POST', path: '/api/rules/templates', body: { keys: ['pay', 'bank_fee'] } },
  ]);
  expect(screen.getByText('2 rules added')).toBeTruthy();
  // The button is another one by then, as these were the first rules.
  await screen.findByRole('grid', { name: 'Rules' });
  expect(await screen.findByRole('switch', { name: 'Pay is on' })).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Add from templates…' }),
    ),
  );
});

it('says why nothing was added, and keeps what was picked', async () => {
  await open(() => refusal(422, 'too_many_rules', 'There can be at most 300 rules'));
  pick('Pay');
  press('Add 1 rule');
  expect(await screen.findByText('There can be at most 300 rules')).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Pay' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('button', { name: 'Add 1 rule' })).toBeTruthy();
});

it('can be loaded again when it could not', async () => {
  let isDown = true;
  openPage('/settings/rules', ({ path }) => {
    if (path !== '/api/rules/templates') return [];
    return isDown ? refusal(400, 'broken', 'Not now') : all;
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add from templates…' }));
  expect(await screen.findByText('Not now')).toBeTruthy();
  isDown = false;
  press('Try again');
  expect(await screen.findByRole('checkbox', { name: 'Pay' })).toBeTruthy();
});
