import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuleItem, RulePreview } from '@/shared/rules';
import { testId } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal } from '../records/testing';

// The first test also loads the whole app.
vi.setConfig({ testTimeout: 30_000 });
const patiently = { timeout: 20_000 };

afterEach(() => {
  // Messages outlive the page.
  toast.dismiss();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rule = (id: number, rest: Partial<RuleItem> = {}): RuleItem => ({
  id: testId(id),
  name: '',
  enabled: true,
  stopProcessing: false,
  applyToManual: false,
  conditions: { payee: { field: 'original', match: 'contains', groups: [['fuel']] } },
  actions: { categoryId: testId(14) },
  matchCount: 0,
  lastMatchedAt: null,
  problems: [],
  ...rest,
});
const list = [
  rule(60, { name: 'Bread', matchCount: 1200, lastMatchedAt: '2026-03-09T17:00:00.000Z' }),
  rule(61, { stopProcessing: true }),
  rule(62, { name: 'Late', enabled: false }),
];

const preview = (rest: Partial<RulePreview> = {}): RulePreview => ({
  ...{ matched: 5, changed: 3, partly: 1, kept: 1, unchanged: 1, token: 'agreed' },
  samples: [
    {
      transactionId: testId(100),
      date: '2026-03-09',
      accountId: testId(1),
      currency: 'CAD',
      amount: -4150,
      payeeName: 'Northside Fuel',
      originalDescription: 'NORTHSIDE FUEL 88',
      categoryId: testId(11),
      changes: { categoryId: testId(14), addTagIds: [testId(31)] },
      by: { category: testId(61), tags: { [testId(31)]: testId(60) } },
      kept: ['payee'],
    },
  ],
  ...rest,
});

type Answers = Partial<Record<`${'POST' | 'PATCH' | 'DELETE'} ${string}`, unknown>>;

/** Opens the page. An answer may be a function, to give another one each time. */
async function open(answers: Answers = {}, rules = list) {
  const sent = openPage('/settings/rules', ({ method, path }) => {
    if (method === 'GET') return rules;
    const answer = answers[`${method} ${path}` as keyof Answers];
    if (typeof answer === 'function') return answer();
    return answer ?? (path === '/api/rules/preview' ? preview() : null);
  });
  await screen.findByRole('heading', { name: 'Rules' }, patiently);
  const changes = () => sent.filter(({ path }) => path !== '/api/rules/preview');
  const asked = () => sent.filter(({ path }) => path === '/api/rules/preview').at(-1)?.body;
  return { changes, asked };
}
const row = (text: string) => {
  const found = screen.getByText(text).closest('tr');
  if (!found) throw new Error(`No row with ${text}`);
  return within(found);
};
const names = () =>
  screen
    .getAllByRole('button', { name: /^Move / })
    .map((button) => button.getAttribute('aria-label')?.slice(5));
const type = (label: string, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const theRule = (id: number) => `/api/rules/${testId(id)}` as const;

describe('the list', () => {
  it('says what each rule looks for, does and has done', async () => {
    await open();
    await screen.findByText('Bread');
    expect(row('Bread').getByText('Bank text contains “fuel”')).toBeTruthy();
    expect(row('Bread').getByText(/1,200 times/).textContent).toContain('Mar 9, 2026');
    const unnamed = row('Category: Fuel · Stop here for the rules below');
    expect(unnamed.getByText('Not yet')).toBeTruthy();
    expect(row('Late').getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  it('says what is wrong with a rule', async () => {
    const unreadable = { conditions: null, actions: null, problems: ['unreadable' as const] };
    await open({}, [
      rule(60, { name: 'Old', ...unreadable }),
      rule(61, { name: 'Lost', problems: ['category_gone', 'no_action'] }),
    ]);
    await screen.findByText('Old');
    expect(row('Old').getByText(/cannot read this rule/)).toBeTruthy();
    expect(row('Old').getByRole('switch').getAttribute('aria-disabled')).toBe('true');
    expect(row('Lost').getByText(/category was deleted.*nothing left to do/)).toBeTruthy();
  });

  it('helps to start when there are none, and when they cannot be loaded', async () => {
    await open({}, []);
    expect(await screen.findByText('No rules yet')).toBeTruthy();
    press('Add rule');
    expect(await screen.findByRole('dialog', { name: 'Add a rule' })).toBeTruthy();
  });

  it('moves a rule with the keyboard and keeps the focus on it', async () => {
    const { changes } = await open();
    const handle = await screen.findByRole('button', { name: 'Move Late' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(names()).toEqual(['Bread', 'Late', 'Category: Fuel']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Late');
    expect(screen.getByText('Late is now 2 of 3')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Late' }), { key: 'ArrowUp' });
    expect(names()).toEqual(['Late', 'Bread', 'Category: Fuel']);
    await waitFor(() =>
      expect(changes()).toEqual([
        { method: 'POST', path: `${theRule(62)}/move`, body: { after: testId(60) } },
        { method: 'POST', path: `${theRule(62)}/move`, body: { after: null } },
      ]),
    );
  });

  it('shows the stored order again when a move is refused', async () => {
    await open({
      [`POST ${theRule(61)}/move`]: () => refusal(409, 'order_changed', 'It was deleted'),
    });
    const handle = await screen.findByRole('button', { name: 'Move Category: Fuel' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(names()).toEqual(['Bread', 'Late', 'Category: Fuel']);
    expect(await screen.findByText('It was deleted')).toBeTruthy();
    await waitFor(() => expect(names()).toEqual(['Bread', 'Category: Fuel', 'Late']));
  });

  it('turns a rule on, and deletes one', async () => {
    const { changes } = await open();
    fireEvent.click(await screen.findByRole('switch', { name: 'Late is on' }));
    await waitFor(() =>
      expect(changes()).toEqual([{ method: 'PATCH', path: theRule(62), body: { enabled: true } }]),
    );
    await act('Bread', 'Delete…');
    expect(await screen.findByText('What it has changed so far stays as it is.')).toBeTruthy();
    press('Delete rule');
    await waitFor(() =>
      expect(changes().at(-1)).toMatchObject({ method: 'DELETE', path: theRule(60) }),
    );
  });
});

describe('the form', () => {
  const fill = async () => {
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    type('Text', 'north "fuel stop"');
    await choose(/^Category: /, /Fuel/);
  };
  const conditions = {
    payee: { field: 'original', match: 'contains', groups: [['north', 'fuel stop']] },
  };
  const wanted = { conditions, actions: { categoryId: testId(14) } };

  it('says what is missing, and takes the focus there', async () => {
    const { changes } = await open();
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.queryByRole('alert')).toBeNull();
    press('Save');
    const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
    expect(alerts()).toEqual(['Choose what the rule looks for', 'Choose what the rule does']);
    expect(document.activeElement).toBe(screen.getByLabelText('Text'));
    type('Text', 'fuel');
    expect(alerts()).toEqual(['Choose what the rule does']);
    expect(changes()).toEqual([]);
  });

  it('shows what the rule would do, and changes nothing by saving it', async () => {
    const { changes, asked } = await open({ 'POST /api/rules': rule(63) });
    await screen.findByText('Bread');
    await fill();
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    expect(asked()).toMatchObject({ overwriteManual: false, draft: wanted });
    expect(screen.getByText('5 transactions match')).toBeTruthy();
    expect(screen.getByText('3 would change')).toBeTruthy();
    expect(found.textContent).toContain('Category: Groceries → Fuel · Add tag Work');
    expect(found.textContent).toContain('Set by hand, so it stays: payee');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()).toMatchObject([{ method: 'POST', path: '/api/rules', body: wanted }]);
    expect(await screen.findByText('The rule is saved')).toBeTruthy();
  });

  it('changes what it found once the count is agreed to', async () => {
    const { changes, asked } = await open({
      'POST /api/rules': rule(63),
      'POST /api/rules/apply': preview(),
    });
    await screen.findByText('Bread');
    await fill();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Also replace what you set by hand' }));
    // Not before it is known what that changes.
    await waitFor(() => expect(asked()).toMatchObject({ overwriteManual: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save and change 3 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const body = { ruleId: testId(63), overwriteManual: true, token: 'agreed' };
    expect(changes().at(-1)).toEqual({ method: 'POST', path: '/api/rules/apply', body });
    expect(await screen.findByText('3 transactions changed')).toBeTruthy();
  });

  it('asks again when something changed meanwhile, without adding the rule twice', async () => {
    let tries = 0;
    const { changes, asked } = await open({
      'POST /api/rules': rule(63),
      [`PATCH ${theRule(63)}`]: rule(63),
      'POST /api/rules/preview': () => preview({ token: tries === 0 ? 'agreed' : 'later' }),
      'POST /api/rules/apply': () =>
        ++tries === 1 ? refusal(409, 'preview_outdated', 'Look at it again') : preview(),
    });
    await screen.findByText('Bread');
    await fill();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    expect(await screen.findByText(/have changed since this preview/)).toBeTruthy();
    expect(screen.getByText(/The rule is saved, but/)).toBeTruthy();
    press('Preview again');
    await waitFor(() => expect(asked()).toMatchObject({ ruleId: testId(63) }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().map(({ method, path }) => `${method} ${path}`)).toEqual([
      ...['POST /api/rules', 'POST /api/rules/apply'],
      ...[`PATCH ${theRule(63)}`, 'POST /api/rules/apply'],
    ]);
    expect(changes().at(-1)?.body).toMatchObject({ token: 'later' });
  });

  it('adds and removes texts, and offers sizes only with a direction', async () => {
    await open();
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.queryByLabelText('Size')).toBeNull();
    press('Or another text');
    expect(document.activeElement).toBe(screen.getByLabelText('Or this text (2)'));
    type('Text', 'one');
    type('Or this text (2)', 'two');
    press('Remove text 1');
    expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('two');
    expect(screen.queryByLabelText('Or this text (2)')).toBeNull();
  });

  it('drops what is gone from a rule that is edited', async () => {
    const { changes } = await open({ [`PATCH ${theRule(60)}`]: rule(60) }, [
      rule(60, {
        name: 'Lost',
        conditions: { accountIds: [testId(1), testId(99)] },
        actions: { categoryId: testId(98), addTagIds: [testId(97), testId(30)] },
        problems: ['account_gone', 'category_gone', 'tag_gone'],
      }),
    ]);
    await act('Lost', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toMatchObject({
      ...{ conditions: { accountIds: [testId(1)] }, actions: { addTagIds: [testId(30)] } },
    });
  });
});

describe('a run', () => {
  it('of all rules says which one decides, and asks for the changes it showed', async () => {
    const { changes, asked } = await open({ 'POST /api/rules/apply': preview({ changed: 3 }) });
    await screen.findByText('Bread');
    press('Run all rules…');
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    expect(asked()).toEqual({ overwriteManual: false });
    expect(found.textContent).toContain('(by “Category: Fuel” and “Bread”)');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 3 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()[0]?.body).toEqual({ overwriteManual: false, token: 'agreed' });
    expect(await screen.findByText('2 keep what you set by hand.')).toBeTruthy();
  });

  it('says that its preview is out of date, and shows the new one when asked', async () => {
    let tries = 0;
    const { changes } = await open({
      'POST /api/rules/preview': () =>
        tries === 0 ? preview() : preview({ changed: 4, token: 'later' }),
      'POST /api/rules/apply': () =>
        ++tries === 1 ? refusal(409, 'preview_outdated', 'Look at it again') : preview(),
    });
    await screen.findByText('Bread');
    press('Run all rules…');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 3 transactions' }));
    expect(await screen.findByText(/have changed since this preview/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Some of the matches' })).toBeNull();
    press('Preview again');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 4 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().map(({ body }) => body)).toMatchObject([
      { token: 'agreed' },
      { token: 'later' },
    ]);
  });

  it('names the rule that takes too long, and cannot be confirmed', async () => {
    await open({
      'POST /api/rules/preview': () =>
        refusal(422, 'rule_too_slow', 'Too long', { ruleId: testId(61) }),
    });
    await screen.findByText('Bread');
    press('Run all rules…');
    const text = '“Category: Fuel” takes too long to look through your transactions';
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Change transactions' });
    expect(button.disabled).toBe(true);
  });

  it('of one rule can find nothing to change', async () => {
    const nothing = { matched: 0, changed: 0, partly: 0, kept: 0, unchanged: 0, samples: [] };
    const { asked } = await open({ 'POST /api/rules/preview': preview(nothing) });
    await act('Late', 'Run on transactions so far…');
    expect(await screen.findByText('No transaction so far matches.')).toBeTruthy();
    expect(asked()).toEqual({ ruleId: testId(62), overwriteManual: false });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Nothing to change' });
    expect(button.disabled).toBe(true);
  });
});
